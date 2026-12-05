use serde::{Deserialize, Serialize};
use url::{Host, Url};

#[derive(Clone, Debug)]
pub struct ConsoleTarget(Url);

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    console_url: String,
}

impl ConsoleTarget {
    pub fn parse(input: &str) -> Result<Self, &'static str> {
        if input.chars().any(char::is_control) {
            return Err("The address must not contain control characters.");
        }
        let mut url = Url::parse(input.trim()).map_err(|_| "Enter a complete HTTPS console address.")?;
        if !url.username().is_empty() || url.password().is_some()
            || url.query().is_some() || url.fragment().is_some()
        {
            return Err("Use an address without credentials, query parameters, or a fragment.");
        }
        let loopback = match url.host() {
            Some(Host::Domain(host)) => host == "localhost",
            Some(Host::Ipv4(ip)) => ip.is_loopback(),
            Some(Host::Ipv6(ip)) => ip.is_loopback(),
            None => return Err("The address needs a host."),
        };
        if url.scheme() != "https" && !(url.scheme() == "http" && loopback) {
            return Err("Remote consoles require HTTPS. HTTP is allowed only for loopback tunnels.");
        }
        if !matches!(url.path(), "/" | "/console" | "/console/") {
            return Err("Enter the server origin or its /console/ address (no proxy prefix).");
        }
        url.set_path("/console/");
        Ok(Self(url))
    }

    pub fn url(&self) -> &str {
        self.0.as_str()
    }

    pub fn allows_navigation(&self, input: &str) -> bool {
        Url::parse(input).is_ok_and(|url| {
            url.username().is_empty() && url.password().is_none()
                && url.origin() == self.0.origin()
        })
    }

    pub fn from_config(input: &str) -> Result<Self, &'static str> {
        let config: Config = serde_json::from_str(input).map_err(|_| "The saved address is invalid; enter it again.")?;
        Self::parse(&config.console_url)
    }

    pub fn to_config(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string_pretty(&Config { console_url: self.url().to_owned() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_origin_or_console_and_normalizes_default_port() {
        for input in ["https://console.example", " https://console.example:443/console/ "] {
            assert_eq!(ConsoleTarget::parse(input).unwrap().url(), "https://console.example/console/");
        }
        assert_eq!(ConsoleTarget::parse("http://127.0.0.1:12800").unwrap().url(), "http://127.0.0.1:12800/console/");
        assert!(ConsoleTarget::parse("http://[::1]:12800/console").is_ok());
    }

    #[test]
    fn rejects_credentials_insecure_remote_and_non_console_urls() {
        for input in [
            "http://console.example", "https://user:password@console.example",
            "https://console.example?token=secret", "https://console.example/#secret",
            "https://console.example/console/login", "https://console.example/prefix",
            "file:///console/", "javascript:alert(1)", "not a URL", "https://console.example/\n",
        ] {
            assert!(ConsoleTarget::parse(input).is_err(), "accepted unsafe target");
        }
    }

    #[test]
    fn navigation_is_exact_origin_without_credentials() {
        let target = ConsoleTarget::parse("https://console.example").unwrap();
        assert!(target.allows_navigation("https://console.example/console/providers?view=all"));
        for input in ["https://console.example.evil/console", "http://console.example/console",
            "https://console.example:444/console", "https://user@console.example/console",
            "file:///console", "ms-settings:privacy", "https://other.example"] {
            assert!(!target.allows_navigation(input));
        }
    }

    #[test]
    fn config_round_trip_contains_only_target_and_revalidates_reads() {
        let target = ConsoleTarget::parse("https://console.example").unwrap();
        let json = target.to_config().unwrap();
        assert_eq!(serde_json::from_str::<serde_json::Value>(&json).unwrap(),
            serde_json::json!({ "console_url": "https://console.example/console/" }));
        assert_eq!(ConsoleTarget::from_config(&json).unwrap().url(), target.url());
        assert!(ConsoleTarget::from_config(r#"{"console_url":"http://remote.example"}"#).is_err());
        assert!(ConsoleTarget::from_config(r#"{"console_url":"https://console.example","password":"secret"}"#).is_err());
    }
}
