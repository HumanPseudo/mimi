# Kali rolling image with the tools referenced by the authorized lab workflow.
# Built locally and launched by Matchlock as a disposable microVM:
#   docker build -t mi-lab-tools:latest .
# or, without a Docker daemon:
#   matchlock build -t mi-lab-tools:latest .
FROM kalilinux/kali-rolling

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        dirb \
        gobuster \
        nikto \
        nmap \
        sqlmap \
        whatweb \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# The harness executes every bash call from /workspace.
RUN mkdir -p /workspace
WORKDIR /workspace

# Keep the guest alive while Matchlock attaches and executes commands.
CMD ["sleep", "infinity"]
