# Changelog

## 2026-12-07

- Gateway calls below urgency 100 use only local models: send `X-VVD-Urgency: 100` to allow cloud providers, as vvd-ai-proxy did.
  fr: les appels sous l'urgence 100 n'utilisent que les modèles locaux: envoyez `X-VVD-Urgency: 100` pour permettre le cloud, comme vvd-ai-proxy.
- LM Studio is a provider now: its model is loaded and unloaded by the `lms` CLI, with memory checks and an idle unload.
  fr: LM Studio est un fournisseur: son modèle est chargé et déchargé par la CLI `lms`, avec vérification de la mémoire et déchargement au repos.
- Anthropic (Claude) is a provider, with chat and image translation. Gemini images go through Imagen.
  fr: Anthropic (Claude) est un fournisseur, avec traduction du chat et des images. Les images Gemini passent par Imagen.
- `X-VVD-Priority` orders calls queued on the same provider, and `/api/savings` estimates the time saved.
  fr: `X-VVD-Priority` ordonne les appels en attente sur un même fournisseur, et `/api/savings` estime le temps économisé.
- `/openapi.json` and `/docs` document the gateway.
  fr: `/openapi.json` et `/docs` documentent la passerelle.
- Image requests fall back to the next provider (OpenAI, then xAI) when one is rate limited, refuses the key, or is down.
  fr: les demandes d'images passent au fournisseur suivant (OpenAI, puis xAI) si l'un est limité, refuse la clé ou est en panne.
- New `/health` for the launcher and tools (which providers have a key; no secrets).
  fr: nouveau `/health` pour le lanceur et les outils (fournisseurs ayant une clé; aucun secret).
- New `/openai/...` passthrough and OpenAI and xAI (Grok) providers, both paid and last in the chain.
  fr: nouveau passage `/openai/...` et fournisseurs OpenAI et xAI (Grok), tous deux payants et en dernier.
