# quilt-topology

The **Graph** primitive of a Quilt cell. Substrate topology. β₁ = E - V + C.

`beta_1` reads the graph as undirected. A link is two cells and an edge kind. Write it on either end or both: it is one link. Write it twice on one end and it is two, which make a cycle. Edges to cells that are not in the map are left out. So are weights, `parents` and `children`.

## License
MIT
