(function () {
  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  // ------------------------------------------------------------------
  // 1. Dashboard manual scan trigger & polling
  // ------------------------------------------------------------------
  const btn = document.getElementById("scan-trigger-btn");
  if (btn) {
    const dryRunBox = document.getElementById("opt-dry-run");
    const mockBox = document.getElementById("opt-mock");
    const retryBox = document.getElementById("opt-retry-failed");
    const modelSelect = document.getElementById("opt-gemini-model");
    const panel = document.getElementById("scan-progress-panel");
    const statusEl = document.getElementById("scan-live-status");
    const logEl = document.getElementById("scan-progress-log");
    const resultBox = document.getElementById("scan-result-summary");
    const sourceErrorsEl = document.getElementById("scan-source-errors");

    let pollTimer = null;

    function renderStatus(data) {
      panel.style.display = "block";
      statusEl.textContent = `Run ${data.id} — Trạng thái: ${data.status} (${data.mode})`;

      if (Array.isArray(data.progress_steps)) {
        logEl.innerHTML = data.progress_steps
          .map((step) => {
            const cls =
              step.level === "error"
                ? "log-error"
                : step.level === "warning"
                  ? "log-warning"
                  : "log-info";
            return `<div class="log-line ${cls}">[${escapeHtml(step.step.toUpperCase())}] ${escapeHtml(step.detail)}</div>`;
          })
          .join("");
        logEl.scrollTop = logEl.scrollHeight;
      }

      const failedSources = (data.source_results || []).filter(
        (s) => s.status === "error" || s.status === "missing_credentials" || s.status === "unsupported"
      );
      if (failedSources.length > 0) {
        sourceErrorsEl.style.display = "block";
        sourceErrorsEl.innerHTML =
          "<strong>Trạng thái nguồn có lưu ý / lỗi:</strong><ul>" +
          failedSources
            .map(
              (s) =>
                `<li><code>${escapeHtml(s.source_name)}</code> [${escapeHtml(s.status)}]: ${escapeHtml(
                  s.error || s.message
                )}</li>`
            )
            .join("") +
          "</ul>";
      } else {
        sourceErrorsEl.style.display = "none";
      }

      if (data.status !== "running") {
        clearInterval(pollTimer);
        pollTimer = null;
        btn.disabled = false;
        btn.textContent = "Quét tin mới nhất";

        let html = `Thu thập: <strong>${data.articles_fetched}</strong> | Mới: <strong>${data.articles_new}</strong> | Trùng: <strong>${data.articles_duplicate}</strong> | Lọc nhiễu: <strong>${data.articles_filtered}</strong> | Phân tích: <strong>${data.articles_analyzed}</strong>`;
        if (data.error_summary) {
          html += `<div style="margin-top:8px;color:#fca5a5;">Lỗi: ${escapeHtml(data.error_summary)}</div>`;
        }
        if (data.has_report && data.report_url) {
          html += `<div style="margin-top:10px;"><a class="btn btn-primary" href="${escapeHtml(
            data.report_url
          )}">Mở báo cáo vừa tạo</a></div>`;
        } else if (data.status === "no_new_articles") {
          html += `<div style="margin-top:8px;color:#fde68a;">Không có tin mới đủ điều kiện phân tích. Gemini API không bị gọi lại.</div>`;
        }
        resultBox.innerHTML = html;
        resultBox.style.display = "block";
      }
    }

    async function pollScan(runId) {
      try {
        const resp = await fetch(`/api/scans/${encodeURIComponent(runId)}`);
        if (!resp.ok) return;
        const data = await resp.json();
        renderStatus(data);
      } catch (err) {
        statusEl.textContent = `Lỗi kết nối khi theo dõi tiến trình: ${err.message}`;
      }
    }

    btn.addEventListener("click", async () => {
      btn.disabled = true;
      btn.textContent = "Đang quét tin...";
      panel.style.display = "block";
      resultBox.style.display = "none";
      sourceErrorsEl.style.display = "none";
      logEl.innerHTML = '<div class="log-line log-info">Đang gửi yêu cầu quét thủ công...</div>';

      try {
        const resp = await fetch("/api/scans", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dry_run: Boolean(dryRunBox && dryRunBox.checked),
            mock: Boolean(mockBox && mockBox.checked),
            retry_failed: Boolean(retryBox && retryBox.checked),
            model: modelSelect ? modelSelect.value : undefined,
          }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) {
          statusEl.textContent = data.error || "Không thể bắt đầu lượt quét.";
          btn.disabled = false;
          btn.textContent = "Quét tin mới nhất";
          return;
        }
        await pollScan(data.run_id);
        pollTimer = setInterval(() => pollScan(data.run_id), 1000);
      } catch (err) {
        statusEl.textContent = `Lỗi gửi yêu cầu: ${err.message}`;
        btn.disabled = false;
        btn.textContent = "Quét tin mới nhất";
      }
    });

    const activeRunId = btn.dataset.activeRunId;
    if (activeRunId) {
      btn.disabled = true;
      btn.textContent = "Đang quét tin...";
      pollScan(activeRunId);
      pollTimer = setInterval(() => pollScan(activeRunId), 1000);
    }
  }

  // ------------------------------------------------------------------
  // 2. AI Market Analysis Agent (Dashboard & Report pages)
  // ------------------------------------------------------------------
  const agentAnalyzeBtn = document.getElementById("agent-generate-report-btn");
  const agentAskBtn = document.getElementById("agent-ask-btn");
  const agentModelSelect = document.getElementById("agent-model-select");
  const agentQuestionInput = document.getElementById("agent-question-input");
  const agentStatusEl = document.getElementById("agent-status-box");
  const agentOutputEl = document.getElementById("agent-output-box");

  if (agentAnalyzeBtn) {
    agentAnalyzeBtn.addEventListener("click", async () => {
      const runId = agentAnalyzeBtn.dataset.runId || "";
      const model = agentModelSelect ? agentModelSelect.value : undefined;
      agentAnalyzeBtn.disabled = true;
      agentAnalyzeBtn.textContent = "AI Agent đang phân tích...";
      if (agentStatusEl) {
        agentStatusEl.className = "alert alert-info";
        agentStatusEl.style.display = "block";
        agentStatusEl.textContent = `Đang gửi lô tin thị trường sang AI Agent (${model || "mặc định"}) để tạo báo cáo phân tầng...`;
      }

      try {
        const resp = await fetch("/api/agent/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ run_id: runId || null, model }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) {
          throw new Error(data.error || "AI Agent không thể tạo báo cáo.");
        }
        if (agentStatusEl) {
          agentStatusEl.className = "alert alert-success";
          agentStatusEl.innerHTML = `Hoàn tất phân tích <strong>${data.article_count}</strong> bài bằng <code>${escapeHtml(
            data.model_used
          )}</code>! <a class="btn btn-primary" style="margin-left:10px;padding:6px 12px;" href="${escapeHtml(
            data.report_url
          )}">Mở báo cáo AI vừa tạo</a>`;
        }
      } catch (err) {
        if (agentStatusEl) {
          agentStatusEl.className = "alert alert-error";
          agentStatusEl.style.display = "block";
          agentStatusEl.textContent = `Lỗi AI Agent: ${err.message}`;
        }
      } finally {
        agentAnalyzeBtn.disabled = false;
        agentAnalyzeBtn.textContent = "Phân tích lô tin hiện có bằng AI Agent";
      }
    });
  }

  if (agentAskBtn) {
    document.querySelectorAll("[data-agent-preset]").forEach((presetBtn) => {
      presetBtn.addEventListener("click", () => {
        if (agentQuestionInput) {
          agentQuestionInput.value = presetBtn.getAttribute("data-agent-preset") || "";
        }
      });
    });

    agentAskBtn.addEventListener("click", async () => {
      const runId = agentAskBtn.dataset.runId || "";
      const model = agentModelSelect ? agentModelSelect.value : undefined;
      const question = agentQuestionInput ? agentQuestionInput.value.trim() : "";

      agentAskBtn.disabled = true;
      agentAskBtn.textContent = "AI Agent đang suy luận...";
      if (agentStatusEl) {
        agentStatusEl.className = "alert alert-info";
        agentStatusEl.style.display = "block";
        agentStatusEl.textContent = `AI Agent (${model || "mặc định"}) đang đọc và tổng hợp dữ liệu thị trường...`;
      }
      if (agentOutputEl) {
        agentOutputEl.style.display = "none";
      }

      try {
        const resp = await fetch("/api/agent/brief", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ run_id: runId || null, model, question }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) {
          throw new Error(data.error || "Không nhận được phản hồi từ AI Agent.");
        }
        if (agentStatusEl) {
          agentStatusEl.className = "alert alert-success";
          if (data.article_count > 0) {
            agentStatusEl.innerHTML = `AI Agent (<code>${escapeHtml(
              data.model_used
            )}</code>) đã phân tích dựa trên <strong>${data.article_count}</strong> bài viết thị trường.`;
          } else {
            agentStatusEl.innerHTML = `AI Agent (<code>${escapeHtml(
              data.model_used
            )}</code>) đã trả lời trực tiếp câu hỏi của bạn.`;
          }
        }
        if (agentOutputEl) {
          agentOutputEl.textContent = data.answer;
          agentOutputEl.style.display = "block";
        }
      } catch (err) {
        if (agentStatusEl) {
          agentStatusEl.className = "alert alert-error";
          agentStatusEl.style.display = "block";
          agentStatusEl.textContent = `Lỗi AI Agent: ${err.message}`;
        }
      } finally {
        agentAskBtn.disabled = false;
        agentAskBtn.textContent = "Hỏi AI Market Agent";
      }
    });
  }
})();
