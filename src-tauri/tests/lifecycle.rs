use iron_lean::ServerLifecycle;
use std::{
    sync::{mpsc, Arc, Mutex},
    thread,
};

#[test]
fn closing_while_preflight_is_stalled_prevents_late_launch() {
    let server = Arc::new(Mutex::new(ServerLifecycle::<()>::default()));
    let (reserved, reservation) = mpsc::channel();
    let (complete, preflight) = mpsc::channel();
    let pending = Arc::clone(&server);
    let startup = thread::spawn(move || {
        assert!(pending.lock().unwrap().reserve(1));
        reserved.send(()).unwrap();
        preflight.recv().unwrap();
        pending
            .lock()
            .unwrap()
            .launch(1, || -> Result<(), ()> {
                panic!("a cancelled preflight must not spawn Lake");
            })
            .unwrap()
    });
    reservation.recv().unwrap();
    server.lock().unwrap().stop(1);
    server.lock().unwrap().close();
    complete.send(()).unwrap();
    assert!(!startup.join().unwrap());
    assert!(!server.lock().unwrap().reserve(2));
}

#[test]
fn a_stop_that_arrives_before_the_start_still_cancels_that_session() {
    let mut server = ServerLifecycle::<()>::default();
    server.stop(1);
    assert!(!server.reserve(1));
    assert!(server.reserve(2));
    assert!(server.launch(2, || Ok::<_, ()>(())).unwrap());
    server.stop(1);
    assert!(server.running(2).is_some());
}
