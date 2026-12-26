use super::{CHANGED, HashMap, Result, Value, cli, read};
use jiff::Timestamp;
use tuki_protocol::{GithubCountedRun, GithubPeriod, GithubRun, GithubTrends};

const DAY: i64 = 86_400;
const PAGE: u64 = 100;

// Bound both the payload and the extra requests for failed jobs. A short read
// must never turn a busy or inaccessible period into an apparent improvement.
struct Search<'a> {
    repo: &'a str,
    remaining: usize,
    deadline: tokio::time::Instant,
}

impl Search<'_> {
    async fn get(&mut self, path: &str) -> Result<Value> {
        if tokio::time::Instant::now() >= self.deadline {
            return Err("Comparison timed out.".into());
        }
        self.remaining = self
            .remaining
            .checked_sub(1)
            .ok_or("Comparison limit reached.")?;
        tokio::time::timeout_at(self.deadline, cli::get(self.repo, path)).await?
    }

    async fn failed(&mut self, run: &GithubRun) -> Result<bool> {
        let data = self
            .get(&format!(
                "actions/runs/{}/attempts/{}/jobs?per_page=100",
                run.id, run.attempt
            ))
            .await?;
        let jobs = data["jobs"].as_array().ok_or(CHANGED)?;
        let mut blocked = false;
        for job in jobs {
            match job["conclusion"].as_str() {
                Some("failure") => (),
                Some("timed_out") => return Ok(true),
                _ => continue,
            }
            if !job["steps"].as_array().ok_or(CHANGED)?.is_empty() {
                return Ok(true);
            }
            let id = job["id"].as_u64().filter(|id| *id > 0).ok_or(CHANGED)?;
            let notes = self
                .get(&format!("check-runs/{id}/annotations?per_page=100"))
                .await?;
            let notes = notes.as_array().ok_or(CHANGED)?;
            if !notes.iter().any(billing_block) {
                if notes.len() >= 100
                    || !notes.iter().any(|n| {
                        n["annotation_level"] == "failure"
                            && n["message"].as_str().is_some_and(|m| !m.is_empty())
                    })
                {
                    return Err(CHANGED.into());
                }
                return Ok(true);
            }
            blocked = true;
        }
        if !blocked || data["total_count"].as_u64() != Some(jobs.len() as u64) {
            return Err(CHANGED.into());
        }
        Ok(false)
    }
}

fn billing_block(note: &Value) -> bool {
    let Some(message) = note["message"].as_str() else {
        return false;
    };
    let message = message.to_ascii_lowercase();
    note["annotation_level"] == "failure"
        && message.contains("job was not started")
        && [
            "spending limit",
            "payments have failed",
            "budget",
            "billing",
        ]
        .iter()
        .any(|phrase| message.contains(phrase))
}

pub(super) async fn compare(
    repo: &str,
    workflow: &str,
    branch: &str,
    days: u8,
) -> Result<GithubTrends> {
    let id = read::number(workflow)?;
    if branch.is_empty()
        || branch.len() > 255
        || branch.contains(char::is_control)
        || !matches!(days, 7 | 14 | 30)
    {
        return Err("Choose a branch and a 7, 14 or 30 day period.".into());
    }
    let end = Timestamp::now().as_second().div_euclid(DAY) * DAY;
    let middle = end - i64::from(days) * DAY;
    let start = middle - i64::from(days) * DAY;

    let mut search = Search {
        repo,
        remaining: 100,
        deadline: tokio::time::Instant::now() + std::time::Duration::from_secs(30),
    };
    let mut latest: HashMap<String, (i64, GithubRun)> = HashMap::new();
    let mut ranges = vec![(start, end)];
    let mut incomplete = false;
    let mut received = false;
    let mut pages = 40;
    let mut promised = None;
    let mut received_rows = 0;
    while let Some((from, to)) = ranges.pop() {
        let created = format!(
            "{}..{}",
            Timestamp::from_second(from)?,
            Timestamp::from_second(to - 1)?
        );
        let mut expected = None;
        for page in 1..=10 {
            if pages == 0 {
                incomplete = true;
                break;
            }
            pages -= 1;
            let mut url = reqwest::Url::parse("https://api.github.com")?;
            url.query_pairs_mut()
                .append_pair("per_page", "100")
                .append_pair("page", &page.to_string())
                .append_pair("branch", branch)
                .append_pair("created", &created);
            let route = format!(
                "actions/workflows/{id}/runs?{}",
                url.query().unwrap_or_default()
            );
            let data = match search.get(&route).await {
                Ok(data) => data,
                Err(error) if !received => return Err(error),
                Err(_) => {
                    incomplete = true;
                    break;
                }
            };
            let total = data["total_count"].as_u64().ok_or(CHANGED)?;
            promised.get_or_insert(total);
            let rows = data["workflow_runs"].as_array().ok_or(CHANGED)?;
            // GitHub caps filtered searches at 1,000. Split even an exact
            // cap, with disjoint inclusive bounds at second precision.
            if page == 1 && total >= 1000 && to - from > 1 {
                let half = from + (to - from) / 2;
                ranges.extend([(from, half), (half, to)]);
                break;
            }
            received = true;
            received_rows += rows.len() as u64;
            incomplete |= total >= 1000
                || expected.replace(total).is_some_and(|n| n != total)
                || rows.len() as u64 != total.saturating_sub((page - 1) * PAGE).min(PAGE);
            for value in rows {
                let mut run = read::workflow_run(repo, workflow, branch, value)?;
                let created = value["created_at"]
                    .as_str()
                    .ok_or(CHANGED)?
                    .parse::<Timestamp>()?
                    .as_second();
                if !(from..to).contains(&created) {
                    return Err(CHANGED.into());
                }
                if value["status"] != "completed" {
                    run.state.clear();
                }
                if let Some((original, old)) = latest.get(&run.id) {
                    if created != *original {
                        return Err(CHANGED.into());
                    }
                    incomplete |= old.attempt == run.attempt;
                    if old.attempt > run.attempt {
                        continue;
                    }
                }
                latest.insert(run.id.clone(), (created, run));
            }
            if total <= page * PAGE || rows.len() as u64 != PAGE {
                break;
            }
        }
    }
    incomplete |= promised.is_some_and(|total| received_rows < total);
    let mut runs: Vec<_> = latest.into_values().collect();
    runs.sort_unstable_by(|(a, x), (b, y)| {
        b.cmp(a)
            .then_with(|| y.id.len().cmp(&x.id.len()))
            .then_with(|| y.id.cmp(&x.id))
    });
    let (mut current, mut previous) = (vec![], vec![]);
    for (created, run) in runs {
        match run.state.as_str() {
            "success" | "timed_out" => (),
            "failure" => match search.failed(&run).await {
                Ok(true) => (),
                Ok(false) => continue,
                Err(_) => {
                    incomplete = true;
                    continue;
                }
            },
            _ => continue,
        }
        let period = if created >= middle {
            &mut current
        } else {
            &mut previous
        };
        period.push(GithubCountedRun {
            id: run.id,
            attempt: run.attempt,
            state: run.state,
            duration_seconds: run.duration_seconds,
            url: run.url,
        });
    }
    Ok(GithubTrends {
        current: period(middle, current)?,
        previous: period(start, previous)?,
        end: Timestamp::from_second(end)?.to_string(),
        incomplete,
    })
}

fn period(start: i64, runs: Vec<GithubCountedRun>) -> Result<GithubPeriod> {
    let failures = runs.iter().filter(|run| run.state != "success").count();
    let failure_rate = (!runs.is_empty()).then(|| 100.0 * failures as f64 / runs.len() as f64);
    let mut times: Vec<_> = runs.iter().filter_map(|run| run.duration_seconds).collect();
    times.sort_unstable();
    let n = times.len();
    let median_seconds =
        (n > 0).then(|| (f64::from(times[(n - 1) / 2]) + f64::from(times[n / 2])) / 2.0);
    Ok(GithubPeriod {
        start: Timestamp::from_second(start)?.to_string(),
        runs,
        failure_rate,
        median_seconds,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn missing_times_affect_only_the_median() {
        let runs = [Some(0), None, Some(5), Some(40), Some(6)]
            .into_iter()
            .enumerate()
            .map(|(i, duration_seconds)| GithubCountedRun {
                id: i.to_string(),
                attempt: 1,
                state: if i == 1 { "failure" } else { "success" }.into(),
                duration_seconds,
                url: String::new(),
            })
            .collect();
        let result = period(0, runs).unwrap();
        assert_eq!(result.failure_rate, Some(20.0));
        assert_eq!(result.median_seconds, Some(5.5));
    }

    #[test]
    fn unrelated_annotations_never_hide_a_failure() {
        for (level, message) in [
            (
                "warning",
                "The job was not started because of the spending limit.",
            ),
            (
                "failure",
                "The job was not started because of a configuration error.",
            ),
            ("failure", "Test failed in the billing module."),
        ] {
            assert!(!billing_block(
                &json!({"annotation_level":level,"message":message})
            ));
        }
    }
}
