# Changelog

## 2026-12-07

- Image requests fall back to the next provider (OpenAI, then xAI) when one is rate limited, refuses the key, or is down.
  fr: les demandes d'images passent au fournisseur suivant (OpenAI, puis xAI) si l'un est limité, refuse la clé ou est en panne.
- New `/health` for the launcher and tools (which providers have a key; no secrets).
  fr: nouveau `/health` pour le lanceur et les outils (fournisseurs ayant une clé; aucun secret).
- New `/openai/...` passthrough and OpenAI and xAI (Grok) providers, both paid and last in the chain.
  fr: nouveau passage `/openai/...` et fournisseurs OpenAI et xAI (Grok), tous deux payants et en dernier.
