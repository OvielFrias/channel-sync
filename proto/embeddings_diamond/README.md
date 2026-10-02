# embeddings_diamond

Microservice that runs in the background of ChannelSync and produces **vector
embeddings** for the data the platform needs to reason over (client metrics,
product text, search queries). It has no UI and no database of its own.

It is **not** part of the request path users hit. The Node/TypeScript backend
(port 4000) owns the GraphQL API the frontend talks to, and that GraphQL service
is the only caller of this microservice: it enqueues embedding jobs here, this
service embeds them off the request thread, and results come back as vectors for
the backend to store and search.

```
frontend ──GraphQL──> backend (GraphQL, :4000) ──HTTP──> embeddings_diamond (:3000)
                                                        └── background embedding work
```

## Running

```bash
cargo run
```

| Flag            | Default | Meaning                                        |
| --------------- | ------- | ---------------------------------------------- |
| `--queue-size`  | `100`   | Max queued jobs before the queue counts as full |
| `--timeout-ms`  | `5000`  | How long a job waits for queue space            |

Listens on `http://127.0.0.1:3000`.

## API

### `POST /queue/{id}`

Queues `id` for embedding.

| Status | Body           | Meaning                                    |
| ------ | -------------- | ------------------------------------------ |
| `202`  | `queued <id>`  | Job accepted                                |
| `408`  | `queue full`   | Queue stayed full for `--timeout-ms`        |
| `503`  | `queue closed` | Service is shutting down                   |

```bash
curl -XPOST localhost:3000/queue/42
```

## Status

Skeleton stage: the endpoint and queue work, but nothing drains the queue yet and
no embedding model is wired up yet (`ort` is a dependency for that). The consumer,
model loading, and a way for the backend to read results back are the next pieces.