use tauri::{
    http::{header, Method, Request, Response, StatusCode},
    ipc::Invoke,
    Url, Wry,
};

pub const SCHEME: &str = "iron-lean-widget";
const HTML: &str = "/infoview.html";
const JS: &str = "text/javascript; charset=utf-8";
const CSS: &str = "text/css; charset=utf-8";
const CSP: &str = concat!(
    "default-src 'none'; script-src iron-lean-widget://localhost blob: 'unsafe-eval' ",
    "'sha256-T1wnEveA+le5AtMOcDJVvmitkobnx0fVLvTyycS2+yE='; ",
    "style-src iron-lean-widget://localhost 'unsafe-inline'; font-src iron-lean-widget://localhost; ",
    "img-src iron-lean-widget://localhost data: blob:; connect-src 'none'; ",
    "frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; ",
    "base-uri 'none'; form-action 'none'"
);

fn is_localhost(url: &Url) -> bool {
    url.host_str() == Some("localhost")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}

fn is_widget_epoch(query: Option<&str>) -> bool {
    query
        .and_then(|query| query.strip_prefix("epoch="))
        .is_some_and(|epoch| {
            !epoch.is_empty()
                && epoch.len() <= 10
                && epoch.bytes().all(|byte| byte.is_ascii_digit())
                && epoch.parse::<u32>().is_ok_and(|value| value != 0)
        })
}

pub fn allows_child_navigation(url: &Url) -> bool {
    url.as_str() == "about:blank"
        || (url.scheme() == SCHEME
            && is_localhost(url)
            && url.path() == HTML
            && url.fragment().is_none()
            && is_widget_epoch(url.query()))
}

pub fn allows_workbench_navigation(url: &Url) -> bool {
    allows_child_navigation(url)
        || (url.scheme() == "tauri"
            && is_localhost(url)
            && matches!(url.path(), "" | "/" | "/index.html")
            && url.query().is_none())
}

pub fn guard_ipc(handler: impl Fn(Invoke<Wry>) -> bool) -> impl Fn(Invoke<Wry>) -> bool {
    move |invoke| {
        if !invoke
            .message
            .webview_ref()
            .url()
            .is_ok_and(|url| url.scheme() != SCHEME)
        {
            invoke
                .resolver
                .reject("Native commands are unavailable in the widget renderer.");
            return true;
        }
        handler(invoke)
    }
}

pub fn respond(request: Request<Vec<u8>>) -> Response<&'static [u8]> {
    let uri = request.uri();
    let response = Response::builder()
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store")
        .header("Referrer-Policy", "no-referrer")
        .header("X-Content-Type-Options", "nosniff");
    if request.method() != Method::GET {
        return response
            .status(StatusCode::METHOD_NOT_ALLOWED)
            .header(header::ALLOW, "GET")
            .body(&[] as &[u8])
            .unwrap();
    }
    let asset: Option<(&str, &[u8])> = if uri.scheme_str() != Some(SCHEME)
        || uri.authority().map(|authority| authority.as_str()) != Some("localhost")
    {
        None
    } else {
        match (uri.path(), uri.query()) {
            (HTML, query) if is_widget_epoch(query) => Some(("text/html; charset=utf-8", include_bytes!("../../src/widget-sandbox.html"))),
            ("/sandbox.js", None) => Some((JS, include_bytes!("../../dist-widget/sandbox.js"))),
            ("/workbench.css", None) => Some((CSS, include_bytes!("../../src/style.css"))),
            ("/index.css", None) => Some((CSS, include_bytes!("../../node_modules/@leanprover/infoview/dist/index.css"))),
            ("/codicon.ttf", _) => Some(("font/ttf", include_bytes!("../../node_modules/@leanprover/infoview/dist/codicon.ttf"))),
            ("/vendor/infoview.js", None) => Some((JS, include_bytes!("../../node_modules/@leanprover/infoview/dist/index.production.min.js"))),
            ("/vendor/react.js", None) => Some((JS, include_bytes!("../../node_modules/@leanprover/infoview/dist/react.production.min.js"))),
            ("/vendor/react-dom.js", None) => Some((JS, include_bytes!("../../node_modules/@leanprover/infoview/dist/react-dom.production.min.js"))),
            ("/vendor/react-jsx-runtime.js", None) => Some((JS, include_bytes!("../../node_modules/@leanprover/infoview/dist/react-jsx-runtime.production.min.js"))),
            _ => None,
        }
    };
    let Some((mime, bytes)) = asset else {
        return response
            .status(StatusCode::NOT_FOUND)
            .body(&[] as &[u8])
            .unwrap();
    };
    let response = if uri.path() == HTML {
        response.header(header::CONTENT_SECURITY_POLICY, CSP)
    } else {
        response
    };
    response
        .header(header::CONTENT_TYPE, mime)
        .body(bytes)
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get(url: &str) -> Response<&'static [u8]> {
        respond(Request::builder().uri(url).body(Vec::new()).unwrap())
    }

    #[test]
    fn only_serves_bundled_widget_assets() {
        for (path, mime) in [
            ("/infoview.html?epoch=1", "text/html; charset=utf-8"),
            ("/sandbox.js", JS),
            ("/workbench.css", CSS),
            ("/index.css", CSS),
            ("/codicon.ttf?hash", "font/ttf"),
            ("/vendor/infoview.js", JS),
            ("/vendor/react.js", JS),
            ("/vendor/react-dom.js", JS),
            ("/vendor/react-jsx-runtime.js", JS),
        ] {
            let response = get(&format!("{SCHEME}://localhost{path}"));
            assert_eq!(response.status(), StatusCode::OK, "{path}");
            assert!(!response.body().is_empty(), "{path}");
            assert_eq!(response.headers()[header::CONTENT_TYPE], mime);
            assert_eq!(response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
            if path.starts_with(HTML) {
                let csp = response.headers()[header::CONTENT_SECURITY_POLICY]
                    .to_str()
                    .unwrap();
                for directive in [
                    "connect-src 'none'",
                    "worker-src 'none'",
                    "frame-src 'none'",
                    "form-action 'none'",
                ] {
                    assert!(
                        csp.split("; ").any(|entry| entry == directive),
                        "{directive}"
                    );
                }
            }
        }
        for url in [
            "iron-lean-widget://example.invalid/sandbox.js",
            "iron-lean-widget://localhost:80/sandbox.js",
            "iron-lean-widget://user@localhost/sandbox.js",
            "iron-lean-widget://localhost/../sandbox.js",
            "iron-lean-widget://localhost/%2e%2e/sandbox.js",
            "iron-lean-widget://localhost/infoview.html?epoch=4&extra=1",
            "iron-lean-widget://localhost/infoview.html?epoch=9999999999",
            "iron-lean-widget://localhost/lean-toolchain",
        ] {
            assert_eq!(get(url).status(), StatusCode::NOT_FOUND, "{url}");
        }
        let response = respond(
            Request::builder()
                .method(Method::POST)
                .uri("iron-lean-widget://localhost/sandbox.js")
                .body(Vec::new())
                .unwrap(),
        );
        assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
    }

    #[test]
    fn restricts_native_navigation_to_the_two_packaged_documents_and_blank() {
        let allows = |url| allows_workbench_navigation(&Url::parse(url).unwrap());
        assert!(allows("tauri://localhost"));
        assert!(allows("iron-lean-widget://localhost/infoview.html?epoch=1"));
        assert!(allows("about:blank"));
        for url in [
            "https://example.invalid/",
            "iron-lean-widget://localhost:80/infoview.html?epoch=1",
            "iron-lean-widget://localhost/infoview.html?epoch=1#fragment",
            "iron-lean-widget://localhost/infoview.html?epoch=non-numeric",
            "iron-lean-widget://localhost/sandbox.js",
        ] {
            assert!(!allows(url), "{url}");
        }
    }
}
