//! User-configured imports. No agent, browser, profile credentials or record values
//! participate in the outbound request.
use super::{Arc, Hub, LabFeature, Result, uuid};
use crate::storage::{AppOperation, AppResult, SourceAction, SourceRequest, SourceRows};
use serde::{
    Deserialize, Deserializer,
    de::{self, MapAccess, Visitor},
};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    net::Ipv4Addr,
    sync::Weak,
    time::{Duration, Instant},
};
use tuki_protocol::{AppRefresh, AppSource, AppSourceAction, AppSourcePage, AppTarget, AppValue};

const MAX: usize = 256 * 1024;
const CHANGED: &str = "Source changed. Reopen it and preview again.";
pub(in crate::runtime) struct Review {
    ticket: String,
    request: SourceRequest,
}

fn now() -> i64 {
    super::super::now() as i64
}

impl Hub {
    async fn source_request(&self, request: SourceRequest) -> Result<Box<AppSourcePage>> {
        let changed = !matches!(
            request.action,
            SourceAction::Read | SourceAction::Preview(..)
        );
        let AppResult::Source(page) = self
            .store
            .app(AppOperation::Source(Box::new(request)))
            .await?
        else {
            return Err("Missing source result.".into());
        };
        if changed {
            self.data.lock().await.apps_revision = uuid();
            self.notify();
        }
        Ok(page)
    }

    pub(in crate::runtime) async fn app_source(
        &self,
        target: AppTarget,
        action: AppSourceAction,
        review: Arc<tokio::sync::Mutex<Option<Review>>>,
    ) -> Result<Box<AppSourcePage>> {
        let access = {
            let data = self.data.lock().await;
            data.require_lab(LabFeature::Apps)?;
            Arc::downgrade(&data.source_access)
        };
        let request = |revision: String, action| SourceRequest {
            target: target.clone(),
            revision,
            now: now(),
            access: access.clone(),
            shutdown: self.app.shutdown.clone(),
            deadline: Instant::now() + Duration::from_secs(600),
            action,
        };
        let op = match action {
            AppSourceAction::Read {} => request(String::new(), SourceAction::Read),
            AppSourceAction::Disconnect { revision } => request(revision, SourceAction::Disconnect),
            AppSourceAction::Pause { revision } => request(revision, SourceAction::Pause),
            AppSourceAction::Apply { ticket } => {
                let mut saved = review.lock().await;
                let mut reviewed = saved
                    .take_if(|r| {
                        r.ticket == ticket
                            && r.request.target == target
                            && r.request.deadline > Instant::now()
                    })
                    .ok_or("Preview expired. Preview the source again.")?;
                reviewed.request.now = now();
                reviewed.request
            }
            AppSourceAction::Preview {
                revision,
                source,
                document,
            } => {
                *review.lock().await = None;
                let page = self
                    .source_request(request(String::new(), SourceAction::Read))
                    .await?;
                if page.state.revision != revision
                    || page.state.source.is_some_and(|s| {
                        s.url != source.url || s.key != source.key || s.columns != source.columns
                    })
                {
                    return Err(CHANGED.into());
                }
                let rows = load(&source, document, &access).await?;
                let mut page = self
                    .source_request(request(
                        revision.clone(),
                        SourceAction::Preview(source.clone(), rows.clone()),
                    ))
                    .await?;
                let ticket = uuid();
                let plan = page.preview.clone().ok_or("Missing preview.")?;
                *review.lock().await = Some(Review {
                    ticket: ticket.clone(),
                    request: request(revision, SourceAction::Apply(source, rows, plan)),
                });
                page.ticket = Some(ticket);
                return Ok(page);
            }
        };
        self.source_request(op).await
    }

    // One worker per profile. Missed intervals coalesce into one refresh, and
    // the next run and imported rows commit together. Never delay chat timers.
    pub(in crate::runtime) fn start_source_refresh(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        let mut shutdown = self.app.shutdown.clone();
        tokio::spawn(async move {
            let mut timer = tokio::time::interval(Duration::from_secs(15));
            timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tokio::select! {
                    _=shutdown.wait_for(|stop|*stop)=>break,
                    _=timer.tick()=>{}
                }
                let Some(hub) = weak.upgrade() else { break };
                tokio::select! {
                    _=shutdown.wait_for(|stop|*stop)=>break,
                    _=hub.refresh_due_source()=>{}
                }
            }
        });
    }

    async fn refresh_due_source(&self) -> Result<()> {
        let access = {
            let data = self.data.lock().await;
            if !data.lab_enabled(LabFeature::Apps) {
                return Ok(());
            }
            Arc::downgrade(&data.source_access)
        };
        let AppResult::DueSource(target, state) =
            self.store.app(AppOperation::DueSource(now())).await?
        else {
            return Ok(());
        };
        let source = state.source.as_ref().ok_or("Missing source.")?;
        let op = |action| SourceRequest {
            target: target.clone(),
            revision: state.revision.clone(),
            access: access.clone(),
            shutdown: self.app.shutdown.clone(),
            deadline: Instant::now() + Duration::from_secs(60),
            now: now(),
            action,
        };
        if let Ok(rows) = load(source, None, &access).await
            && self
                .source_request(op(SourceAction::Refresh(rows)))
                .await
                .is_ok()
        {
            return Ok(());
        }
        // A newer schedule, publication or revocation also invalidates this failure.
        self.source_request(op(SourceAction::Failed)).await?;
        Ok(())
    }
}

async fn load(
    source: &AppSource,
    document: Option<String>,
    access: &Weak<()>,
) -> Result<SourceRows> {
    if source.columns.is_empty()
        || source.columns.len() > 64
        || source
            .columns
            .values()
            .chain([&source.key])
            .any(|s| s.trim().is_empty() || s.len() > 128)
    {
        return Err("Choose a unique key and map the required fields.".into());
    }
    let bytes = match (&source.url, document) {
        (Some(address), None) => {
            tokio::time::timeout(Duration::from_secs(12), fetch(address, access))
                .await
                .map_err(|_| "The feed took too long to respond.")??
        }
        (None, Some(text)) if source.refresh == AppRefresh::Manual => text.into_bytes(),
        _ => return Err("Choose a public HTTPS feed or a manual JSON file.".into()),
    };
    parse(source, &bytes)
}

fn endpoint(address: &str) -> Result<reqwest::Url> {
    let invalid =
        "Use a public HTTPS address without credentials, custom ports, query or fragment.";
    let url = reqwest::Url::parse(address).map_err(|_| invalid)?;
    let domain = url.domain().ok_or(invalid)?;
    if address.len() > 2048
        || url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !domain.contains('.')
        || domain.ends_with('.')
        || domain.ends_with(".local")
        || domain.ends_with(".localhost")
        || address.contains(['@', '\\'])
        || address.chars().any(char::is_control)
    {
        return Err(invalid.into());
    }
    Ok(url)
}

fn public(ip: Ipv4Addr) -> bool {
    !matches!(
        ip.octets(),
        [0 | 10 | 127 | 224..=255, ..]
            | [100, 64..=127, ..]
            | [169, 254, ..]
            | [172, 16..=31, ..]
            | [192, 0, 0 | 2, _]
            | [192, 88, 99, _]
            | [192, 168, ..]
            | [198, 18 | 19, ..]
            | [198, 51, 100, _]
            | [203, 0, 113, _]
            | [168, 63, 129, 16]
    )
}

async fn fetch(address: &str, access: &Weak<()>) -> Result<Vec<u8>> {
    let url = endpoint(address)?;
    let host = url.domain().ok_or("Missing host.")?;
    let failed = "Cannot read the public feed. Check the address and connection.";
    let mut ips = tokio::net::lookup_host((host, 443))
        .await
        .map_err(|_| failed)?
        .filter(|a| a.is_ipv4());
    let addr = ips.next().ok_or(failed)?;
    if std::iter::once(addr)
        .chain(ips)
        .any(|a| !matches!(a.ip(),std::net::IpAddr::V4(ip) if public(ip)))
    {
        return Err("The feed must have a public IPv4 address.".into());
    }
    // Pin the checked address for this request. Keep the original TLS name.
    let client = reqwest::Client::builder()
        .no_proxy()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .resolve(host, addr)
        .build()
        .map_err(|_| failed)?;
    if access.upgrade().is_none() {
        return Err("Apps access expired.".into());
    }
    let mut response = client
        .get(url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|_| failed)?;
    if !response.status().is_success() {
        return Err("The feed did not return a successful response.".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| failed)? {
        if bytes.len() + chunk.len() > MAX {
            return Err("Source exceeds 256 KiB.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

struct Row(BTreeMap<String, Value>);
impl<'de> Deserialize<'de> for Row {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct Columns;
        impl<'de> Visitor<'de> for Columns {
            type Value = Row;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a JSON object")
            }
            fn visit_map<M: MapAccess<'de>>(
                self,
                mut map: M,
            ) -> std::result::Result<Row, M::Error> {
                let mut fields = BTreeMap::new();
                while let Some((key, value)) = map.next_entry()? {
                    if fields.insert(key, value).is_some() {
                        return Err(de::Error::custom("duplicate column"));
                    }
                }
                Ok(Row(fields))
            }
        }
        d.deserialize_map(Columns)
    }
}

fn parse(source: &AppSource, bytes: &[u8]) -> Result<SourceRows> {
    if bytes.len() > MAX {
        return Err("Source exceeds 256 KiB.".into());
    }
    let data: Vec<Row> = serde_json::from_slice(bytes)
        .map_err(|_| "Expected a JSON array of objects with no duplicate columns.")?;
    if !(1..=50).contains(&data.len()) {
        return Err("Choose a feed with 1 to 50 records.".into());
    }
    let mut rows = BTreeMap::new();
    let mut size = 0;
    for (i, Row(row)) in data.into_iter().enumerate() {
        let key = match row.get(&source.key) {
            Some(Value::String(s)) if !s.trim().is_empty() && s.len() <= 256 => s.clone(),
            Some(Value::Number(n)) if n.is_i64() => n.to_string(),
            _ => return Err(format!("Row {} needs a text or integer key.", i + 1).into()),
        };
        let mut fields = BTreeMap::new();
        for (id, column) in &source.columns {
            let value = match row.get(column) {
                Some(Value::String(s)) => AppValue::Text(s.clone()),
                Some(Value::Number(n))
                    if n.as_i64()
                        .is_some_and(|n| n.unsigned_abs() <= 9_007_199_254_740_991) =>
                {
                    AppValue::Number(n.as_i64().unwrap())
                }
                Some(Value::Bool(b)) => AppValue::Flag(*b),
                _ => {
                    return Err(format!(
                        "Check mapped columns in row {}. Use text, integers or booleans.",
                        i + 1
                    )
                    .into());
                }
            };
            size += id.len() + column.len() + serde_json::to_vec(&value)?.len();
            if size > MAX {
                return Err("Mapped data exceeds 256 KiB.".into());
            }
            fields.insert(id.clone(), value);
        }
        if rows.insert(key, fields).is_some() {
            return Err("Duplicate keys. Choose a unique column.".into());
        }
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_addresses_must_be_public_and_credential_free() {
        assert!(endpoint("https://example.org/products.json").is_ok());
        for address in [
            "http://example.org",
            "https://localhost",
            "https://host.local",
            "https://user@example.org",
            "https://example.org:444/",
            "https://example.org/?x",
            "https://example.org/#x",
            "https://[::1]/",
            "https://2130706433/",
            "https://127.0.0.1/",
            "https://example.org./",
        ] {
            assert!(endpoint(address).is_err(), "{address}");
        }
        for n in 0..=255 {
            for ip in [
                [127, n, 1, 2],
                [10, n, 0, 1],
                [169, 254, n, 1],
                [192, 168, n, 2],
                [172, 16 + n % 16, n, 1],
                [100, 64 + n % 64, n, 1],
                [224 + n % 32, 0, 0, 1],
            ] {
                assert!(!public(ip.into()));
            }
        }
        assert!(public([8, 8, 8, 8].into()));
    }

    #[test]
    fn source_rows_require_unique_keys_and_supported_fields() {
        let source = AppSource {
            url: None,
            key: "id".into(),
            refresh: AppRefresh::Manual,
            columns: [("title".into(), "name".into())].into(),
        };
        for input in [
            r#"[]"#,
            r#"[{}]"#,
            r#"[{"id":1,"name":"X","name":"Y"}]"#,
            r#"[{"id":1,"name":"X"},{"id":"1","name":"Y"}]"#,
            r#"[{"id":" ","name":"X"}]"#,
            r#"[{"id":1,"name":null}]"#,
            r#"[{"id":1,"name":1.5}]"#,
            r#"[{"id":1,"name":9007199254740992}]"#,
            r#"[{"id":1,"name":[] }]"#,
            r#"[{"id":1,"name":{} }]"#,
        ] {
            assert!(parse(&source, input.as_bytes()).is_err(), "{input}");
        }
        let mut values = Vec::new();
        for key in 1..=51 {
            values.push(serde_json::json!({"id":key,"name":"Pear","ignored":"other"}));
            let result = parse(&source, &serde_json::to_vec(&values).unwrap());
            if key <= 50 {
                let rows = result.unwrap();
                assert_eq!(rows.len(), key);
                assert!(
                    rows.values()
                        .all(|row| row.len() == 1 && row["title"] == AppValue::Text("Pear".into()))
                );
            } else {
                assert!(result.is_err());
            }
        }
        let mut bytes = br#"[{"id":1,"name":"Pear"}]"#.to_vec();
        bytes.resize(MAX, b' ');
        assert!(parse(&source, &bytes).is_ok());
        bytes.push(b' ');
        assert!(parse(&source, &bytes).is_err());
    }
}
