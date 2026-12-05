use iron_lean::loogle::{
    build_loogle_doc_url, percent_encode_rfc3986, search_loogle_with, validate_loogle_query,
    validate_test_loogle_url, LoogleEndpoint, LoogleOutcome, LoogleSlot,
};
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
    time::Duration,
};

fn spawn_mock_loogle(
    handler: impl Fn(String) -> (u16, String) + Send + Sync + 'static,
) -> (u16, Arc<AtomicBool>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let stop = Arc::new(AtomicBool::new(false));
    let stop_bg = Arc::clone(&stop);
    let handler = Arc::new(handler);
    thread::spawn(move || {
        while !stop_bg.load(Ordering::Acquire) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let h = Arc::clone(&handler);
                    thread::spawn(move || {
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                        let mut buf = [0u8; 4096];
                        let n = stream.read(&mut buf).unwrap_or(0);
                        let req = String::from_utf8_lossy(&buf[..n]).into_owned();
                        let (code, body) = h(req);
                        let reason = match code {
                            200 => "OK",
                            503 => "Service Unavailable",
                            _ => "Error",
                        };
                        let resp = format!(
                            "HTTP/1.1 {code} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = stream.write_all(resp.as_bytes());
                    });
                }
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(10));
                }
                Err(_) => break,
            }
        }
    });
    (port, stop)
}

#[test]
fn validates_queries_percent_encoding_doc_urls_and_loopback_override() {
    assert_eq!(
        validate_loogle_query("  Nat.add_comm  ").unwrap(),
        "Nat.add_comm"
    );
    assert!(validate_loogle_query("").is_err());
    assert!(validate_loogle_query("   ").is_err());
    assert!(validate_loogle_query(&"a".repeat(513)).is_err());
    assert!(validate_loogle_query("bad\nquery").is_err());
    assert!(validate_loogle_query("bad\u{202e}query").is_err());

    assert_eq!(
        percent_encode_rfc3986("∀ n : ℕ"),
        "%E2%88%80%20n%20%3A%20%E2%84%95"
    );
    assert_eq!(percent_encode_rfc3986("List.head?"), "List.head%3F");

    // Doc URL accepts real Lean/Mathlib names containing `?`, `/`, `#`, `«`, `»` and percent-encodes fragment!
    assert_eq!(
        build_loogle_doc_url("Init.Data.List.Basic", "List.head?").unwrap(),
        "https://leanprover-community.github.io/mathlib4_docs/Init/Data/List/Basic.html#List.head%3F"
    );
    assert_eq!(
        build_loogle_doc_url("Init.Notation", "«term_/_»").unwrap(),
        "https://leanprover-community.github.io/mathlib4_docs/Init/Notation.html#%C2%ABterm_%2F_%C2%BB"
    );
    assert_eq!(
        build_loogle_doc_url("Init.Notation", "«term#[_,]»").unwrap(),
        "https://leanprover-community.github.io/mathlib4_docs/Init/Notation.html#%C2%ABterm%23%5B_%2C%5D%C2%BB"
    );

    // Rejects unsafe module names and invalid declaration names.
    for bad_mod in [
        "",
        "Init..Basic",
        "../Init",
        "Init/Basic",
        "Init%2FBasic",
        "Init.Bad-Mod",
    ] {
        assert!(
            build_loogle_doc_url(bad_mod, "Nat.add").is_err(),
            "expected error for module {bad_mod:?}"
        );
    }
    for bad_name in [
        "",
        "has space",
        "has\nnewline",
        "has\u{202e}bidi",
        &"x".repeat(513),
    ] {
        assert!(
            build_loogle_doc_url("Init.Core", bad_name).is_err(),
            "expected error for name {bad_name:?}"
        );
    }

    // Loopback URL validator fails closed on non-loopback or non-/json URLs.
    assert!(validate_test_loogle_url("http://127.0.0.1:8080/json").is_ok());
    for bad_url in [
        "https://loogle.lean-lang.org/json",
        "http://localhost:8080/json",
        "http://127.0.0.1:0/json",
        "http://127.0.0.1:+8080/json",
        "http://127.0.0.1:8080/other",
        "http://127.0.0.1:8080/json?x=1",
        "http://user@127.0.0.1:8080/json",
        "http://127.0.0.2:8080/json",
    ] {
        assert!(
            validate_test_loogle_url(bad_url).is_err(),
            "expected rejection for {bad_url}"
        );
    }
}

#[test]
fn handles_hits_multiline_sanitization_503_json_empty_oversize_and_superseding_cancel() {
    let (port, stop) = spawn_mock_loogle(|req| {
        let first_line = req.lines().next().unwrap_or("");
        if first_line.contains("q=Nat.add_comm") {
            let mut hits = Vec::new();
            for i in 0..55 {
                hits.push(serde_json::json!({
                    "name": format!("Nat.hit_{i}?"),
                    "module": "Init.Data.Nat.Basic",
                    "type": " (n m : ℕ) : n + m = m + n\n  -- line 2",
                    "doc": if i == 0 { serde_json::json!("Doc\x1b[31m line 1\nline 2\u{202e}") } else { serde_json::Value::Null }
                }));
            }
            (
                200,
                serde_json::json!({
                    "count": 55,
                    "heartbeats": 123,
                    "header": "Found 55 declarations.\nShowing first batch.\n",
                    "hits": hits
                })
                .to_string(),
            )
        } else if first_line.contains("q=overload") {
            (
                503,
                serde_json::json!({
                    "error": "Loogle is currently under load,\nplease try again later.",
                    "heartbeats": 0,
                    "suggestions": ["Nat.add_comm"]
                })
                .to_string(),
            )
        } else if first_line.contains("q=empty") {
            (200, "{}".to_owned())
        } else if first_line.contains("q=oversize") {
            (200, "x".repeat(2 * 1024 * 1024 + 2048))
        } else if first_line.contains("q=stall") {
            thread::sleep(Duration::from_secs(10));
            (200, "{}".to_owned())
        } else {
            (200, "not json".to_owned())
        }
    });

    let endpoint = LoogleEndpoint::LoopbackTest(format!("http://127.0.0.1:{port}/json"));
    let slot = LoogleSlot::new();

    // 1. Successful response with 55 hits -> truncated at 50, multiline preserved, ANSI/BiDi stripped, leading space trimmed!
    let ok = search_loogle_with(1, "Nat.add_comm", &endpoint, &slot).unwrap();
    match ok {
        LoogleOutcome::Completed { result } => {
            assert_eq!(result.count, Some(55));
            assert_eq!(result.hits.len(), 50);
            assert!(result.truncated_hits);
            assert_eq!(
                result.header.as_deref(),
                Some("Found 55 declarations.\nShowing first batch.")
            );
            assert_eq!(
                result.hits[0].r#type,
                "(n m : ℕ) : n + m = m + n\n  -- line 2"
            );
            let doc = result.hits[0].doc.as_deref().unwrap();
            assert!(doc.contains("Doc line 1\nline 2"));
            assert!(!doc.contains("\x1b[31m"));
            assert!(!doc.contains('\u{202e}'));
        }
        LoogleOutcome::Cancelled => panic!("unexpected cancel"),
    }

    // 2. HTTP 503 JSON surfaces structured multiline error + suggestions!
    let load = search_loogle_with(2, "overload", &endpoint, &slot).unwrap();
    match load {
        LoogleOutcome::Completed { result } => {
            assert_eq!(
                result.error.as_deref(),
                Some("Loogle is currently under load,\nplease try again later.")
            );
            assert_eq!(result.suggestions, vec!["Nat.add_comm".to_owned()]);
        }
        LoogleOutcome::Cancelled => panic!("unexpected cancel"),
    }

    // 3. Empty `{}` response parses cleanly with 0 hits and no error.
    let empty = search_loogle_with(3, "empty", &endpoint, &slot).unwrap();
    match empty {
        LoogleOutcome::Completed { result } => {
            assert!(result.hits.is_empty());
            assert!(result.error.is_none());
        }
        LoogleOutcome::Cancelled => panic!("unexpected cancel"),
    }

    // 4. Oversized > 2 MiB response triggers explicit size-limit error immediately.
    let oversize_err = search_loogle_with(4, "oversize", &endpoint, &slot).unwrap_err();
    assert!(
        oversize_err.contains("maximum size limit") || oversize_err.contains("exceeded"),
        "got: {oversize_err}"
    );

    // 5. Malformed JSON returns clear error.
    assert!(search_loogle_with(5, "badjson", &endpoint, &slot).is_err());

    // 6. Rapid superseding search cancels stalled job 6 cleanly without ReserveError::Busy!
    let slot_bg = slot.clone();
    let ep_bg = endpoint.clone();
    let stalled = thread::spawn(move || search_loogle_with(6, "stall", &ep_bg, &slot_bg));
    thread::sleep(Duration::from_millis(120));
    let superseding = search_loogle_with(7, "empty", &endpoint, &slot).unwrap();
    assert!(matches!(superseding, LoogleOutcome::Completed { .. }));
    assert!(matches!(
        stalled.join().unwrap().unwrap(),
        LoogleOutcome::Cancelled
    ));

    // 7. Direct cancel and close on LoogleSlot.
    slot.cancel(8);
    assert!(matches!(
        search_loogle_with(8, "empty", &endpoint, &slot).unwrap(),
        LoogleOutcome::Cancelled
    ));
    let closed_slot = LoogleSlot::new();
    closed_slot.close();
    assert!(search_loogle_with(1, "empty", &endpoint, &closed_slot).is_err());

    stop.store(true, Ordering::Release);
}

#[test]
fn handles_chunked_oversize_esc_multibyte_field_caps_headers_500_and_302() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let stop = Arc::new(AtomicBool::new(false));
    let stop_bg = Arc::clone(&stop);
    let saw_headers = Arc::new(AtomicBool::new(false));
    let saw_headers_bg = Arc::clone(&saw_headers);

    thread::spawn(move || {
        while !stop_bg.load(Ordering::Acquire) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let saw = Arc::clone(&saw_headers_bg);
                    thread::spawn(move || {
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                        let mut buf = [0u8; 4096];
                        let n = stream.read(&mut buf).unwrap_or(0);
                        let req = String::from_utf8_lossy(&buf[..n]).into_owned();
                        let lower = req.to_ascii_lowercase();
                        if lower.contains("accept: application/json")
                            && lower.contains("user-agent: iron-lean/")
                        {
                            saw.store(true, Ordering::Release);
                        }
                        let first = req.lines().next().unwrap_or("");
                        if first.contains("q=chunked_big") {
                            // No Content-Length! Forces curl to stream to Rust so Rust's 2 MiB streaming cap triggers!
                            let header = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n";
                            let _ = stream.write_all(header.as_bytes());
                            let block = vec![b'a'; 64 * 1024];
                            for _ in 0..40 {
                                if stream.write_all(&block).is_err() {
                                    break;
                                }
                            }
                        } else if first.contains("q=caps") {
                            let suggestions: Vec<String> = (0..15)
                                .map(|i| format!("sug\tline\n{i}_{}", "x".repeat(600)))
                                .collect();
                            let body = serde_json::json!({
                                "count": 1,
                                "header": format!("\x1bℕ\x1b∀ {}", "h".repeat(700)),
                                "suggestions": suggestions,
                                "hits": [{
                                    "name": format!("Nat.\x1bℕ{}", "n".repeat(600)),
                                    "module": format!("Init.{}", "m".repeat(300)),
                                    "type": "t".repeat(1200),
                                    "doc": format!("\x1bℕ{}", "d".repeat(2500))
                                }]
                            })
                            .to_string();
                            let resp = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            );
                            let _ = stream.write_all(resp.as_bytes());
                        } else if first.contains("q=http500") {
                            let body = "<html>500 Internal Server Error</html>";
                            let resp = format!(
                                "HTTP/1.1 500 Internal Server Error\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            );
                            let _ = stream.write_all(resp.as_bytes());
                        } else if first.contains("q=redirect") {
                            let resp = "HTTP/1.1 302 Found\r\nLocation: https://evil.example/json\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                            let _ = stream.write_all(resp.as_bytes());
                        }
                    });
                }
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(10));
                }
                Err(_) => break,
            }
        }
    });

    let endpoint = LoogleEndpoint::LoopbackTest(format!("http://127.0.0.1:{port}/json"));
    let slot = LoogleSlot::new();

    // 1. Chunked (no Content-Length) > 2 MiB triggers Rust's exact streaming size-limit error!
    let err = search_loogle_with(1, "chunked_big", &endpoint, &slot).unwrap_err();
    assert_eq!(
        err,
        "Loogle response exceeded the 2 MiB maximum size limit."
    );
    assert!(saw_headers.load(Ordering::Acquire));

    // 2. ESC + multibyte UTF-8 (`\x1bℕ`) does not panic, single-line collapses \t/\n to space, and every field respects its exact byte cap!
    match search_loogle_with(2, "caps", &endpoint, &slot).unwrap() {
        LoogleOutcome::Completed { result } => {
            let header = result.header.unwrap();
            assert!(header.len() <= 512, "header len {}", header.len());
            assert!(header.starts_with("ℕ∀ "));
            assert_eq!(result.suggestions.len(), 12);
            assert!(result.suggestions[0].starts_with("sug line 0_"));
            assert!(result.suggestions[0].len() <= 512);
            let hit = &result.hits[0];
            assert!(hit.name.len() <= 512);
            assert!(hit.module.len() <= 256);
            assert!(hit.r#type.len() <= 1024);
            assert!(hit.doc.as_deref().unwrap().len() <= 2048);
        }
        LoogleOutcome::Cancelled => panic!("unexpected cancel"),
    }

    // 3. Non-200 non-JSON (HTTP 500 HTML) returns clear status error.
    let err500 = search_loogle_with(3, "http500", &endpoint, &slot).unwrap_err();
    assert!(err500.contains("HTTP 500"), "got: {err500}");

    // 4. Redirect (HTTP 302) is NOT followed (--max-redirs 0, no -L) and returns HTTP 302 error.
    let err302 = search_loogle_with(4, "redirect", &endpoint, &slot).unwrap_err();
    assert!(err302.contains("HTTP 302"), "got: {err302}");

    stop.store(true, Ordering::Release);
}
