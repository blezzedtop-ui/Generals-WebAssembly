# SignalX AI

SignalX AI — XAU/USD and BTC/USD paper-only analysis terminal.

Source snapshot: `7fd7b92d7e15e40152baba96bb12d43272c23675` from `blezzedtop-ui/Xauusd` (`signalx-ai-v2`). The removed PRO website/runtime is excluded. The shared AI provider routing and indicator libraries remain intact.

Application and Dockerfile: `signalx_ai_v2/`. Build with `docker build -t signalx-ai signalx_ai_v2`. Configure secrets only through the deployment platform, not Git. The previous Generals project is preserved in branch `backup-generals-2026-12-07`.
