### Forward sends finish instead of staying stuck

Forwarding now ends with a clear item-level failure when the original or local send path does not answer. The draft remains available with Retry and Edit, and retries reuse the same send key. Large attachments can finish downloading over a slow connection.
