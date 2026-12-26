use super::*;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpListener;

#[test]
fn a_link_needs_a_private_https_address_or_this_computer() {
    let origin = |link: &str| parse(link).map(|(origin, _, _)| origin);
    for (link, expected) in [
        (
            "https://studio.example.org/#host-link=studio.code",
            "https://studio.example.org",
        ),
        (
            " https://studio.example.org:9443/#host-link=studio.code\n",
            "https://studio.example.org:9443",
        ),
        (
            "http://127.0.0.1:8080/#host-link=studio.code",
            "http://127.0.0.1:8080",
        ),
        (
            "http://[::1]:8080/#host-link=studio.code",
            "http://[::1]:8080",
        ),
    ] {
        assert_eq!(origin(link).as_deref(), Some(expected), "{link}");
    }
    for link in [
        "",
        "code",
        "https://studio.example.org",
        "https://studio.example.org/#host=code",
        "https://studio.example.org/#host-link=code",
        "https://studio.example.org/#host-link=.code",
        "https://studio.example.org/#host-link=studio.",
        "https://studio.example.org/#host-link=studio.code.more",
        "https://studio.example.org/#host-link=studio.code&extra",
        "https://studio.example.org/#host-link=studio%20name.code",
        "https://studio.example.org/#pair=code",
        "https://studio.example.org/path#host-link=studio.code",
        "https://studio.example.org/?query#host-link=studio.code",
        "https://user@studio.example.org/#host-link=studio.code",
        "https://user:password@studio.example.org/#host-link=studio.code",
        "http://studio.example.org/#host-link=studio.code",
        "http://192.0.2.4/#host-link=studio.code",
        "http://localhost:8080/#host-link=studio.code",
        "http://127.0.0.1.example.org/#host-link=studio.code",
        "https://localhost/#host-link=studio.code",
        "ftp://127.0.0.1/#host-link=studio.code",
    ] {
        assert_eq!(origin(link), None, "{link}");
    }
}

/// Answer one plain HTTP request with fixed text.
async fn answer(response: &'static str) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = [0; 2048];
        let _ = tokio::io::AsyncReadExt::read(&mut socket, &mut request).await;
        socket.write_all(response.as_bytes()).await.unwrap();
        let _ = socket.shutdown().await;
    });
    origin
}

#[tokio::test]
async fn an_unusable_answer_tells_an_old_host_from_one_that_is_off() {
    let elsewhere =
        "HTTP/1.1 302 Found\r\nlocation: http://127.0.0.1:1/\r\ncontent-length: 0\r\n\r\n";
    for (response, expected) in [
        (
            "HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n",
            HostStatus::Update,
        ),
        (
            "HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n",
            HostStatus::Update,
        ),
        (
            "HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\n\r\n",
            HostStatus::Offline,
        ),
        (elsewhere, HostStatus::Offline),
        (
            "HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n",
            HostStatus::Offline,
        ),
        (
            "HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\nupgrade: websocket\r\nsec-websocket-accept: wrong\r\n\r\n",
            HostStatus::Offline,
        ),
    ] {
        let status = dial(&answer(response).await, LIST_LIMIT).await.err();
        assert_eq!(status, Some(expected), "{response}");
    }
    let closed = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", closed.local_addr().unwrap());
    drop(closed);
    assert_eq!(
        dial(&origin, LIST_LIMIT).await.err(),
        Some(HostStatus::Offline)
    );
}

async fn sockets() -> (
    WebSocketStream<tokio::io::DuplexStream>,
    WebSocketStream<tokio::io::DuplexStream>,
) {
    let (near, far) = tokio::io::duplex(64 * 1024);
    (
        WebSocketStream::from_raw_socket(near, Role::Client, None).await,
        WebSocketStream::from_raw_socket(far, Role::Server, None).await,
    )
}

#[tokio::test(start_paused = true)]
async fn a_sleeping_host_is_noticed_and_an_idle_one_stays_connected() {
    let start = tokio::time::Instant::now();
    let (mut ws, _asleep) = sockets().await;
    let ended: Outcome<HostReply> = receive(&mut ws).await;
    assert_eq!(ended.err(), Some(HostStatus::Offline));
    assert_eq!(start.elapsed(), CHECK * 2);

    let (mut ws, mut awake) = sockets().await;
    tokio::spawn(async move {
        // Reading answers each check until this host has something to say.
        let _ = timeout(CHECK * 20, async { while awake.next().await.is_some() {} }).await;
        let text = serde_json::to_string(&HostReply::Unlinked).unwrap();
        awake.send(Message::text(text)).await.unwrap();
        std::future::pending::<()>().await;
    });
    let reply: Outcome<HostReply> = receive(&mut ws).await;
    assert!(matches!(reply, Ok(HostReply::Unlinked)));
}

#[tokio::test]
async fn an_ended_link_differs_from_a_restart_and_an_unknown_reply() {
    use tokio_tungstenite::tungstenite::protocol::CloseFrame;
    let closing = |code: u16| {
        Message::Close(Some(CloseFrame {
            code: code.into(),
            reason: "".into(),
        }))
    };
    for (message, expected) in [
        (closing(4401), HostStatus::Ended),
        (closing(1001), HostStatus::Offline),
        (Message::Close(None), HostStatus::Offline),
        (Message::text(r#"{"type":"later"}"#), HostStatus::Update),
        (Message::text("not json"), HostStatus::Update),
    ] {
        let (mut ws, mut other) = sockets().await;
        other.send(message).await.unwrap();
        let ended: Outcome<HostReply> = receive(&mut ws).await;
        assert_eq!(ended.err(), Some(expected));
    }
}
