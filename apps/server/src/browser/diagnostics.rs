//! Keep only fixed descriptions, a source basename and a line. Console arguments,
//! stack text and arbitrary exception messages can contain form values.
use super::*;

impl Browser {
    pub(super) fn set_diagnostics(&self, id: &str, enabled: bool) -> Result<(), String> {
        let cdp = self.cdp_now().ok_or("Browser disconnected.")?;
        let mut tabs = self.tabs();
        let tab = tabs.tabs.get_mut(id).ok_or("Tab closed.")?;
        if tab.owner.is_some() || tab.kind != TabKind::Web {
            return Err("Choose a personal web tab.".into());
        }
        if enabled == tab.diagnostics.is_some() {
            return Ok(());
        }
        tab.diagnostics = enabled.then(Vec::new);
        tab.diagnostics_since = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs_f64()
            * 1000.0;
        let methods = if enabled {
            ["Runtime.enable", "Log.enable"]
        } else {
            ["Runtime.disable", "Log.disable"]
        };
        for method in methods {
            cdp.send(Some(&tab.session), method, json!({}));
        }
        self.publish(&tabs);
        Ok(())
    }
}

pub(super) fn record(rows: &mut Vec<String>, method: &str, params: &Value) -> bool {
    if rows.len() >= 12 {
        return false;
    }
    let (message, detail) = if method == "Runtime.exceptionThrown" {
        let detail = &params["exceptionDetails"];
        let message = match detail["exception"]["className"].as_str() {
            Some("TypeError") => "Uncaught TypeError",
            Some("ReferenceError") => "Uncaught ReferenceError",
            Some("SyntaxError") => "Uncaught SyntaxError",
            Some("RangeError") => "Uncaught RangeError",
            _ => "Uncaught error",
        };
        (message, detail)
    } else {
        let entry = &params["entry"];
        if entry["level"] != "error" {
            return false;
        }
        let message = match entry["source"].as_str() {
            Some("network") => "Request failed",
            Some("security") => "Browser blocked a resource",
            Some("javascript") => "Script failed",
            _ => return false,
        };
        (message, entry)
    };
    let frame = &detail["stackTrace"]["callFrames"][0];
    let source = if frame["url"].is_string() {
        frame
    } else {
        detail
    };
    let mut row = message.to_owned();
    if let Some(url) = source["url"]
        .as_str()
        .and_then(web_url)
        .and_then(|s| reqwest::Url::parse(&s).ok())
        && let Some(file) = url.path_segments().and_then(|mut p| p.next_back())
        && file.len() <= 64
        && !file.starts_with('.')
        && file
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-._".contains(&c))
        && file.rsplit_once('.').is_some_and(|(_, ext)| {
            matches!(
                ext,
                "js" | "mjs" | "css" | "html" | "ts" | "tsx" | "jsx" | "json" | "png" | "svg"
            )
        })
    {
        row.push_str(" in ");
        row.push_str(file);
        if let Some(line) = source["lineNumber"].as_u64().filter(|n| *n < 10_000_000) {
            row.push_str(&format!(":{}", line + 1));
        }
    }
    if rows.contains(&row) {
        return false;
    }
    rows.push(row);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_safe_diagnostic_fields_leave_the_tab() {
        let mut rows = vec![];
        let url = "https://example.org/private/script.js?token=private#private";
        let fault = json!({"exceptionDetails":{"exception":{"className":"TypeError","description":"private"},"url":url,"lineNumber":12}});
        assert!(record(&mut rows, "Runtime.exceptionThrown", &fault));
        assert!(!record(&mut rows, "Runtime.exceptionThrown", &fault));
        for source in ["network", "security"] {
            assert!(record(
                &mut rows,
                "Log.entryAdded",
                &json!({"entry":{"source":source,"level":"error","url":url,"text":"private"}})
            ));
        }
        assert_eq!(
            rows,
            [
                "Uncaught TypeError in script.js:13",
                "Request failed in script.js",
                "Browser blocked a resource in script.js"
            ]
        );
    }
}
