# quilt-murmur

The **Murmur** primitive of a Quilt cell. Gossip protocol for inter-cell communication.

Today it holds the queues and filters by topic. It does not send anything. Carry the messages yourself: `take_outbox` on one cell, `receive` on the next.

## License
MIT
