# Use the official production-ready Apollo MCP server image
FROM ghcr.io/apollographql/apollo-mcp-server:latest

# Create a data directory for the GraphQL assets
WORKDIR /data

# Copy the local configuration, schema, and MCP operation files into the image
COPY config.yaml /data/config.yaml
COPY schema.graphql /data/schema.graphql
COPY operations /data/operations

# Expose the default Streamable HTTP port used by the server
EXPOSE 8000

# Tell the binary to launch using the bundled configuration file
ENTRYPOINT ["apollo-mcp-server"]
CMD ["/data/config.yaml"]
