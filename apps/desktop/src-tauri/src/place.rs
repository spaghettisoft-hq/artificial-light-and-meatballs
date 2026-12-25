//! Which addresses belong to ALM, and where a link leads.

use tauri::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Goes {
    /// Opens in the window.
    Here,
    /// Opens in the default browser.
    Browser,
    Nowhere,
}

/// The one address of the server in this app.
#[derive(Debug, Clone)]
pub(crate) struct Site {
    home: Url,
}

impl Site {
    pub(crate) fn new(origin: &str) -> Result<Self, String> {
        let home = Url::parse(origin).map_err(|error| format!("{origin}: {error}"))?;
        let is_here = home.scheme() == "http" && home.host_str() == Some("127.0.0.1");
        if !is_here || home.origin().ascii_serialization() != origin {
            return Err(format!("{origin} is not an address of this machine"));
        }
        Ok(Self { home })
    }

    /// The page at `path`, which may have a query.
    pub(crate) fn page(&self, path: &str) -> Url {
        let (path, query) = match path.split_once('?') {
            Some((path, query)) => (path, Some(query)),
            None => (path, None),
        };
        // Setting the path, and never joining it, keeps "//elsewhere" on this origin.
        let mut page = self.home.clone();
        page.set_path(path);
        page.set_query(query);
        page
    }

    pub(crate) fn owns(&self, url: &Url) -> bool {
        url.origin() == self.home.origin() && url.username().is_empty() && url.password().is_none()
    }
}

/// What happens when the page, or a link in it, goes to `url`. Until the server is up nothing is ours
/// but an empty page and the offline one.
pub(crate) fn decide(site: Option<&Site>, url: &Url) -> Goes {
    if site.is_some_and(|site| site.owns(url))
        || url.as_str() == "about:blank"
        || is_offline_page(url, cfg!(windows))
    {
        return Goes::Here;
    }
    match url.scheme() {
        "http" | "https" | "mailto" => Goes::Browser,
        _ => Goes::Nowhere,
    }
}

/// The path behind `alm://project/<id>/scene/<id>?t=<seconds>` or `alm://open/<any path>`. The web app
/// reads both, so this only takes the scheme off.
pub(crate) fn path_for(link: &Url) -> Option<String> {
    if link.scheme() != "alm" {
        return None;
    }
    let path = match link.host_str()? {
        "project" if link.path().len() > 1 => format!("/project{}", link.path()),
        "open" if link.path().is_empty() => "/".to_owned(),
        "open" => link.path().to_owned(),
        _ => return None,
    };
    if ["/api", "/media", "/mcp", "/enter"]
        .iter()
        .any(|part| path.starts_with(part))
    {
        return None;
    }
    Some(with_query(&path, link.query()))
}

/// Everything in an address after the machine.
pub(crate) fn path_of(url: &Url) -> String {
    with_query(url.path(), url.query())
}

fn with_query(path: &str, query: Option<&str>) -> String {
    query.map_or_else(|| path.to_owned(), |query| format!("{path}?{query}"))
}

/// The page inside the app, for when the server can't start. It says `why`.
pub(crate) fn offline_page(theme: &str, why: &str) -> Result<Url, String> {
    let page = format!("{}/index.html", offline_origin(cfg!(windows)));
    Url::parse_with_params(&page, [("theme", theme), ("why", why)])
        .map_err(|error| error.to_string())
}

/// `WebView2` cannot open a scheme of our own, so on Windows Tauri answers for this host instead.
/// Nothing leaves the machine.
const fn offline_origin(windows: bool) -> &'static str {
    if windows {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    }
}

fn is_offline_page(url: &Url, windows: bool) -> bool {
    let inside = |origin: &str| {
        Url::parse(origin).is_ok_and(|page| {
            (page.scheme(), page.host(), page.port()) == (url.scheme(), url.host(), url.port())
        })
    };
    // Windows names it either way.
    inside(offline_origin(false)) || (windows && inside(offline_origin(true)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const STUDIO: &str = "http://127.0.0.1:4300";

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn the_studio_is_on_this_machine_and_nowhere_else() {
        assert!(Site::new(STUDIO).is_ok());
        for bad in [
            "https://127.0.0.1:4300",
            "http://studio.example",
            // The cookie is for the number.
            "http://localhost:4300",
            "http://127.0.0.1:4300/",
            "http://127.0.0.1:4300/p/1",
            "http://someone@127.0.0.1:4300",
            "unix:/run/alm.sock",
            "",
        ] {
            assert!(Site::new(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn only_the_studio_opens_in_the_window() {
        let site = Site::new(STUDIO).unwrap();
        for (address, goes) in [
            ("http://127.0.0.1:4300/p/1?f=3", Goes::Here),
            ("about:blank", Goes::Here),
            ("tauri://localhost/index.html?theme=studio-dark", Goes::Here),
            // Something else on the same machine.
            ("http://127.0.0.1:4398/", Goes::Browser),
            ("https://127.0.0.1:4300/", Goes::Browser),
            ("http://127.0.0.1.evil.test:4300/", Goes::Browser),
            ("http://x@127.0.0.1:4300/", Goes::Browser),
            ("mailto:someone@example.com", Goes::Browser),
            ("file:///etc/passwd", Goes::Nowhere),
            ("ipc://localhost/plugin", Goes::Nowhere),
            ("data:text/html,hi", Goes::Nowhere),
            ("ssh://studio.example", Goes::Nowhere),
            ("alm://open/", Goes::Nowhere),
        ] {
            assert_eq!(decide(Some(&site), &url(address)), goes, "{address}");
        }
        assert_eq!(decide(None, &url("about:blank")), Goes::Here);
        assert_ne!(decide(None, &url(STUDIO)), Goes::Here);
    }

    #[test]
    fn each_system_has_its_own_offline_page() {
        let page = offline_page("studio-dark", "The disk is full & done.").unwrap();
        assert!(is_offline_page(&page, cfg!(windows)));
        assert_eq!(
            page.query(),
            Some("theme=studio-dark&why=The+disk+is+full+%26+done.")
        );
        for (address, windows, elsewhere) in [
            ("tauri://localhost/index.html", true, true),
            ("http://tauri.localhost/index.html", true, false),
            ("http://tauri.localhost:8080/", false, false),
            ("http://localhost/index.html", false, false),
            ("http://tauri.localhost.evil.test/", false, false),
            ("https://tauri.localhost/", false, false),
        ] {
            assert_eq!(is_offline_page(&url(address), true), windows, "{address}");
            assert_eq!(
                is_offline_page(&url(address), false),
                elsewhere,
                "{address}"
            );
        }
    }

    #[test]
    fn links_from_other_apps_stay_in_the_studio() {
        let site = Site::new(STUDIO).unwrap();
        for (link, path) in [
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
            ("alm://open/enter?ticket=1", None),
            ("alm://delete/p1", None),
            ("https://evil.test/", None),
        ] {
            let found = path_for(&url(link));
            assert_eq!(found.as_deref(), path, "{link}");
            let Some(path) = path else { continue };
            let page = site.page(path);
            assert_eq!(page.as_str(), format!("{STUDIO}{path}"), "{link}");
            assert!(site.owns(&page), "{link}");
            assert_eq!(path_of(&page), path);
        }
    }
}
