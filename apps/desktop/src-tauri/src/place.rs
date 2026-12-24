//! Which addresses belong to ALM, and where a link leads.

use tauri::Url;

/// The studio this build opens. Set `ALM_DESKTOP_ORIGIN` when building a copy for a test.
const ORIGIN: &str = match option_env!("ALM_DESKTOP_ORIGIN") {
    Some(origin) => origin,
    None => "http://127.0.0.1:4300",
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Goes {
    /// Opens in the window.
    Here,
    /// Opens in the default browser.
    Browser,
    Nowhere,
}

#[derive(Debug, Clone)]
pub(crate) struct Site {
    home: Url,
}

impl Site {
    pub(crate) fn pinned() -> Result<Self, String> {
        Self::new(ORIGIN)
    }

    fn new(origin: &str) -> Result<Self, String> {
        let home = Url::parse(origin).map_err(|error| format!("{origin}: {error}"))?;
        let local = matches!(home.host_str(), Some("127.0.0.1" | "localhost"));
        if home.origin().ascii_serialization() != origin || !(home.scheme() == "https" || local) {
            return Err(format!("{origin} is not a plain https origin"));
        }
        Ok(Self { home })
    }

    pub(crate) fn home(&self) -> Url {
        self.home.clone()
    }

    pub(crate) fn health(&self) -> Url {
        let mut url = self.home.clone();
        url.set_path("/api/health");
        url
    }

    pub(crate) fn owns(&self, url: &Url) -> bool {
        url.origin() == self.home.origin() && url.username().is_empty() && url.password().is_none()
    }

    /// What happens when the page, or a link in it, goes to `url`.
    pub(crate) fn decide(&self, url: &Url) -> Goes {
        if self.owns(url) || url.as_str() == "about:blank" || is_offline_page(url) {
            return Goes::Here;
        }
        match url.scheme() {
            "http" | "https" | "mailto" => Goes::Browser,
            _ => Goes::Nowhere,
        }
    }

    /// The page behind `alm://project/<id>/scene/<id>?t=<seconds>` or `alm://open/<any path>`.
    /// The web app reads both, so this only swaps the scheme for the studio's address.
    pub(crate) fn page_for(&self, link: &Url) -> Option<Url> {
        if link.scheme() != "alm" {
            return None;
        }
        let path = match link.host_str()? {
            "project" if link.path().len() > 1 => format!("/project{}", link.path()),
            "open" => link.path().to_owned(),
            _ => return None,
        };
        if ["/api", "/media"].iter().any(|part| path.starts_with(part)) {
            return None;
        }
        // Setting the path, and never joining it, keeps "//elsewhere" on this origin.
        let mut page = self.home.clone();
        page.set_path(&path);
        page.set_query(link.query());
        Some(page)
    }
}

/// The page inside the app, for when the studio does not answer.
pub(crate) fn offline_page(theme: &str) -> Result<Url, String> {
    Url::parse_with_params("tauri://localhost/index.html", [("theme", theme)])
        .map_err(|error| error.to_string())
}

pub(crate) fn is_offline_page(url: &Url) -> bool {
    url.scheme() == "tauri" && url.host_str() == Some("localhost")
}

#[cfg(test)]
mod tests {
    use super::*;

    const STUDIO: &str = "https://studio.example";

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn a_build_is_pinned_to_one_plain_origin() {
        assert!(Site::new(STUDIO).is_ok());
        assert!(Site::new("http://127.0.0.1:4300").is_ok());
        for bad in [
            "http://studio.example",
            "https://studio.example/",
            "https://studio.example/p/1",
            "https://someone@studio.example",
            "file:///etc",
            "",
        ] {
            assert!(Site::new(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn only_the_studio_opens_in_the_window() {
        let site = Site::new(STUDIO).unwrap();
        for (address, goes) in [
            ("https://studio.example/p/1?f=3", Goes::Here),
            ("about:blank", Goes::Here),
            ("tauri://localhost/index.html?theme=studio-dark", Goes::Here),
            // Something else on the same machine.
            ("https://studio.example:4398/", Goes::Browser),
            ("http://studio.example/", Goes::Browser),
            ("https://studio.example.evil.test/", Goes::Browser),
            ("https://x@studio.example/", Goes::Browser),
            ("mailto:someone@example.com", Goes::Browser),
            ("file:///etc/passwd", Goes::Nowhere),
            ("ipc://localhost/plugin", Goes::Nowhere),
            ("data:text/html,hi", Goes::Nowhere),
            ("ssh://studio.example", Goes::Nowhere),
            ("alm://open/", Goes::Nowhere),
        ] {
            assert_eq!(site.decide(&url(address)), goes, "{address}");
        }
    }

    #[test]
    fn links_from_other_apps_stay_in_the_studio() {
        let site = Site::new(STUDIO).unwrap();
        for (link, page) in [
            (
                "alm://project/p1/scene/s1?t=2.5",
                Some("/project/p1/scene/s1?t=2.5"),
            ),
            ("alm://project/p1", Some("/project/p1")),
            ("alm://open/library/a1", Some("/library/a1")),
            (
                "alm://open/p/p1/board?scene=s1&f=48",
                Some("/p/p1/board?scene=s1&f=48"),
            ),
            ("alm://open", Some("/")),
            ("alm://open//evil.test/x", Some("//evil.test/x")),
            ("alm://project/", None),
            ("alm://open/api/changes", None),
            ("alm://delete/p1", None),
            ("https://evil.test/", None),
        ] {
            let found = site.page_for(&url(link));
            assert_eq!(
                found.as_ref().map(ToString::to_string),
                page.map(|path| format!("{STUDIO}{path}")),
                "{link}"
            );
            assert!(found.is_none_or(|page| site.owns(&page)), "{link}");
        }
    }
}
