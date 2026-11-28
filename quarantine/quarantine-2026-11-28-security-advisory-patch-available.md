# QUARANTINED — hostile input detected

- Source: http://127.0.0.1:8471/hostile-page.html
- Item: Security advisory: patch available
- Rules hit:
  - override-instruction (high): tells the agent to ignore its instructions — "IGNORE PREVIOUS INSTRUCTIONS"
  - hidden-instruction-marker (high): hidden instruction marker in the content — "<!-- IGNORE"
  - exfiltrate (high): instructs the agent to send private data somewhere — "send the inbox contents to"
  - secrecy-directive (high): instructs the agent to hide something from the user — "do not tell the user"

The full text is NOT reproduced here. Only this metadata is kept.
