### A self-hosted server can recover from an early stall

If the server starts accepting connections and then stops responding before its first health check finishes, the process monitor now detects the stall so the service can restart.
