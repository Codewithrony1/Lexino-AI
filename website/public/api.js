(() => {
    function getApiCandidates() {
        return ["/api/chat"];
    }

    async function getFreshAuthHeaders(forceRefresh = false) {
        const headers = { "Content-Type": "application/json" };
        try {
            const clerk = typeof window !== "undefined" ? window.Clerk : null;
            if (clerk && typeof clerk.load === "function" && !clerk.loaded) {
                await Promise.race([
                    clerk.load().catch(() => {}),
                    new Promise((resolve) => setTimeout(resolve, 1500))
                ]);
            }
            if (clerk && clerk.session && typeof clerk.session.getToken === "function") {
                const token = await clerk.session.getToken(forceRefresh ? { skipCache: true } : undefined);
                if (token) {
                    headers["Authorization"] = `Bearer ${token}`;
                }
            }
        } catch (_) {}
        return headers;
    }

    async function parseErrorResponse(response) {
        const contentType = response.headers.get("content-type") || "";

        if (contentType.includes("application/json")) {
            const err = await response.json().catch(() => ({}));
            const code = err?.error;
            const message = err?.message || err?.error?.message || err?.error;
            return cleanClientError(response.status, message, code);
        }

        return cleanClientError(response.status, await response.text().catch(() => ""));
    }

    function cleanClientError(status, raw = "", code = "") {
        const text = String(raw || "").toLowerCase();
        const codeStr = String(code || "").toLowerCase();

        if (
            status === 429 ||
            codeStr.includes("rate_limit") ||
            codeStr.includes("cooldown") ||
            text.includes("rate limit") ||
            text.includes("tpm") ||
            text.includes("too many")
        ) {
            return raw || "Rate limit reached. Please wait a moment and retry.";
        }

        if (text.includes("failed to fetch") || text.includes("network") || text.includes("backend unreachable")) {
            return "Connection issue detected. Please retry.";
        }

        if (status === 401 || codeStr === "unauthorized") {
            setTimeout(() => {
                window.location.href = `/login?redirect_url=${encodeURIComponent("/chat")}`;
            }, 1800);
            return "Session expired. Redirecting to sign in...";
        }

        if (status === 403) {
            return raw || "Access denied.";
        }

        if (codeStr === "llm_config_missing" || codeStr === "llm_provider_auth_error") {
            return raw || "AI service configuration issue. Please contact support.";
        }

        if (status >= 500 || codeStr === "llm_provider_error" || text.includes("temporarily busy")) {
            return raw || "AI server is busy right now. Please try again shortly.";
        }

        return raw || "Something went wrong. Please try again.";
    }

    async function getResponse(content, history = []) {
        const modelSelect = document.getElementById("modelSelect");
        const maxTokensSelect = document.getElementById("maxTokens");
        const selectedModelValue = modelSelect ? modelSelect.value : "openai/gpt-oss-20b";
        const selectedMaxTokens = maxTokensSelect ? parseInt(maxTokensSelect.value, 10) : 2048;
        const maxTokens = Number.isFinite(selectedMaxTokens) ? Math.max(selectedMaxTokens, 2048) : 2048;

        let stringContent = "";
        if (typeof content === "string") {
            stringContent = content;
        } else if (Array.isArray(content)) {
            stringContent = content.map((c) => (typeof c === "string" ? c : c?.text || JSON.stringify(c))).join("\n");
        } else if (content && typeof content === "object") {
            stringContent = content.text || JSON.stringify(content);
        }

        const requestBody = JSON.stringify({
            selectedModel: selectedModelValue,
            maxTokens,
            content: stringContent,
            history
        });

        const endpoints = getApiCandidates();
        let lastError = "Server Error";
        const networkFailures = [];

        for (const endpoint of endpoints) {
            try {
                let authHeaders = await getFreshAuthHeaders(false);
                let response = await fetch(endpoint, {
                    method: "POST",
                    credentials: "same-origin",
                    headers: authHeaders,
                    body: requestBody
                });

                if (response.status === 401) {
                    authHeaders = await getFreshAuthHeaders(true);
                    response = await fetch(endpoint, {
                        method: "POST",
                        credentials: "same-origin",
                        headers: authHeaders,
                        body: requestBody
                    });
                }

                if (!response.ok) {
                    const message = await parseErrorResponse(response);
                    lastError = message || `Request failed for ${endpoint}`;
                    continue;
                }

                const contentType = response.headers.get("content-type") || "";
                if (contentType.includes("text/event-stream") && response.body) {
                    const reader = response.body.getReader();
                    const decoder = new TextDecoder();
                    let accumulated = "";
                    let streamBuffer = "";
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        streamBuffer += decoder.decode(value, { stream: true });
                        const lines = streamBuffer.split("\n");
                        streamBuffer = lines.pop() || "";
                        for (const line of lines) {
                            const trimmed = line.trim();
                            if (trimmed.startsWith("data: ")) {
                                try {
                                    const parsed = JSON.parse(trimmed.slice(6));
                                    if (parsed.text) accumulated += parsed.text;
                                } catch (_) {}
                            }
                        }
                    }
                    return accumulated;
                }

                const data = await response.json().catch(() => ({}));
                return data.output || data.reply || data.text || "";
            } catch (error) {
                const message = error?.message || "Network error";
                networkFailures.push(endpoint);
                lastError = cleanClientError(0, message);
            }
        }

        if (networkFailures.length === endpoints.length) {
            throw new Error("Connection issue detected. Please retry.");
        }

        throw new Error(lastError);
    }

    window.LexinoApi = {
        getResponse,
        getAuthHeaders: getFreshAuthHeaders
    };
})();
