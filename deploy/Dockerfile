# syntax=docker/dockerfile:1

# --- Stage 1: Go builder -------------------------------------------------
# Builds the marbled server binary and the provably-fair simulator WASM, and
# grabs Go's wasm_exec.js runtime shim. CGO is off so the binary is static and
# can run in a distroless/static base.
FROM golang:1.26.3 AS gobuild
WORKDIR /src

# Cache module downloads independently of source changes.
COPY go.mod go.sum ./
RUN go mod download

COPY . .

ENV CGO_ENABLED=0 GOOS=linux
# -gcflags fmahash=<all-ones> disables FMA fusion so the server reproduces race
# outcomes bit-identically to the GOOS=js/GOARCH=wasm verifier the public runs
# (wasm has no FMA; arm64/amd64 fuse a*b+c into one rounding, diverging ~1 ULP —
# enough to flip vertical@v4 finish orders). MUST match NOFMA in the Makefile;
# `make fma-check` / `make wasm-verify` assert it stays zero. See Makefile header.
RUN go build -trimpath -ldflags="-s -w" \
    -gcflags=all=-d=fmahash=1111111111111111111111111111111111111111111111111111111111111111 \
    -o /out/marbled ./cmd/marbled

# Provably-fair simulator → WASM, plus the runtime shim Vite bundles into dist.
RUN GOOS=js GOARCH=wasm go build -o /out/sim.wasm ./cmd/sim-wasm \
 && cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" /out/wasm_exec.js

# --- Stage 2: web builder ------------------------------------------------
# Installs deps, drops the WASM artifacts into public/ so Vite bundles them,
# then builds the production SPA into dist/.
FROM node:25-bookworm-slim AS webbuild
WORKDIR /web

COPY web/package.json web/package-lock.json* ./
RUN npm ci

COPY web/ ./
COPY --from=gobuild /out/sim.wasm /out/wasm_exec.js ./public/
RUN npm run build

# --- Stage 3: runtime ----------------------------------------------------
# distroless/static: just the static binary, CA certs, and the built frontend.
FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app

COPY --from=gobuild /out/marbled /app/marbled
COPY --from=webbuild /web/dist /app/web

ENV ADDR=:8080 STATIC_DIR=/app/web
EXPOSE 8080
USER nonroot:nonroot
ENTRYPOINT ["/app/marbled"]
