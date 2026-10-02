use std::time::Duration;

use axum::{
    Router,
    extract::{Path, State},
    http::StatusCode,
    routing::post,
};
use clap::Parser;
use tokio::{net::TcpListener, sync::mpsc};

const PORT: u16 = 3000;

#[derive(Parser)]
struct Args {
    #[arg(long, default_value_t = 100)]
    queue_size: usize,

    #[arg(long, default_value_t = 5_000)]
    timeout_ms: u64,
}

#[derive(Clone)]
struct AppState {
    tx: mpsc::Sender<u64>,
    timeout: Duration,
}

async fn enqueue(State(state): State<AppState>, Path(id): Path<u64>) -> (StatusCode, String) {
    match tokio::time::timeout(state.timeout, state.tx.send(id)).await {
        Ok(Ok(())) => (StatusCode::ACCEPTED, format!("queued {id}")),
        Ok(Err(_)) => (StatusCode::SERVICE_UNAVAILABLE, "queue closed".into()),
        Err(_) => (StatusCode::REQUEST_TIMEOUT, "queue full".into()),
    }
}

#[tokio::main]
async fn main() {
    let args = Args::parse();

    let (tx, _rx) = mpsc::channel(args.queue_size);
    let state = AppState {
        tx,
        timeout: Duration::from_millis(args.timeout_ms),
    };

    let listener = TcpListener::bind(("127.0.0.1", PORT)).await.unwrap();
    println!(
        "listening on http://127.0.0.1:{PORT} (queue_size={}, timeout={}ms)",
        args.queue_size, args.timeout_ms
    );

    let app: Router = Router::new()
        .route("/queue/{id}", post(enqueue))
        .with_state(state);

    axum::serve(listener, app).await.unwrap();
}
