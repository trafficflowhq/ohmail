### Self-hosting: a model server's address may end in /v1

`OHMAIL_OLLAMA_BASE_URL` and `OHMAIL_ANTHROPIC_BASE_URL` work with and without `/v1` at the end. Before, the ending was added twice and every AI request failed.
