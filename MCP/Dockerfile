# Apollo MCP Server v2.1.0, pinned to its multi-arch index digest. The image has no shell.
FROM ghcr.io/apollographql/apollo-mcp-server:v2.1.0@sha256:73603b76a9937c71eec6229947a0b76f91b6ba82c411845ec4590d2347f0bc08

WORKDIR /data
COPY config.yaml schema.graphql /data/
COPY operations /data/operations
# Apollo loads every .md file under /data/prompts as an MCP prompt.
COPY prompts /data/prompts

EXPOSE 8000
ENTRYPOINT ["apollo-mcp-server"]
CMD ["/data/config.yaml"]
