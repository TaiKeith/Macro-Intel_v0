import { useState, useRef, useCallback } from "react";

const CATEGORIES = [
  { id: "all",           label: "ALL SIGNALS",   icon: "◈" },
  { id: "macro",         label: "MACRO",          icon: "📊" },
  { id: "geopolitics",   label: "GEO·POL",        icon: "🌐" },
  { id: "central_banks", label: "CENTRAL BANKS",  icon: "🏦" },
  { id: "commodities",   label: "COMMODITIES",    icon: "⚡" },
  { id: "crypto",        label: "CRYPTO/DeFi",    icon: "₿"  },
];

const SENTIMENT_CONFIG = {
  BULLISH: { color: "#00ff9d", bg: "rgba(0,255,157,0.07)",   short: "▲" },
  BEARISH: { color: "#ff4560", bg: "rgba(255,69,96,0.07)",   short: "▼" },
  NEUTRAL: { color: "#ffc107", bg: "rgba(255,193,7,0.07)",   short: "◆" },
  MIXED:   { color: "#9b59b6", bg: "rgba(155,89,182,0.07)",  short: "⟺" },
};

const ASSET_CLASSES = ["Equities", "Bonds", "FX", "Commodities", "Crypto", "Rates"];

const QUERY_PROMPTS = {
  all:           "latest macro economic news geopolitical events central bank decisions commodity prices cryptocurrency markets today",
  macro:         "latest macroeconomic data GDP inflation CPI employment trade balance fiscal policy today",
  geopolitics:   "latest geopolitical tensions conflicts sanctions trade wars political risk markets today",
  central_banks: "Federal Reserve ECB Bank of England BOJ interest rate decisions monetary policy today",
  commodities:   "oil gold copper natural gas commodity prices supply disruption news today",
  crypto:        "Bitcoin Ethereum crypto DeFi regulation institutional adoption market news today",
};

const COOLDOWN_SECS = 60;

// ─── Gemini API call with Google Search grounding ────────────────────────────
async function callGemini(apiKey, prompt, signal) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;

  const body = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.4,
      maxOutputTokens: 8192,
    },
  };

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const msg = err?.error?.message || `HTTP ${res.status}`;
    if (res.status === 429) throw new Error("Rate limited — wait 30s and retry");
    if (res.status === 400) throw new Error(`Bad request: ${msg}`);
    if (res.status === 403) throw new Error("Invalid API key — check your .env file");
    throw new Error(msg);
  }

  const data = await res.json();
  // Extract text from the first candidate
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts.map(p => p.text || "").join("\n");
}

// ─── Parse JSON array from Gemini response ───────────────────────────────────
function parseSignals(text) {
  // Strip markdown fences if present
  const clean = text.replace(/```json|```/gi, "").trim();
  // Find the outermost JSON array
  const start = clean.indexOf("[");
  const end   = clean.lastIndexOf("]");
  if (start === -1 || end === -1) return [];
  try {
    const parsed = JSON.parse(clean.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

// ─── Prompt ──────────────────────────────────────────────────────────────────
function buildPrompt(category) {
  return `You are a senior macro strategist at a top-tier hedge fund. Search Google for TODAY's most market-moving news about: ${QUERY_PROMPTS[category]}.

Return ONLY a raw JSON array — no markdown fences, no explanation, no prose before or after.

The array must contain exactly 5 signal objects followed by 1 summary object.

Signal object shape (all fields required):
{
  "id": 1,
  "headline": "concise headline max 10 words",
  "category": "macro|geopolitics|central_banks|commodities|crypto",
  "sentiment": "BULLISH|BEARISH|NEUTRAL|MIXED",
  "confidence": 78,
  "summary": "2 sentence factual summary with specific numbers/names from today's news",
  "marketImpact": "2 sentence analysis of direct market implications",
  "assetImpacts": {
    "Equities":    { "direction": "UP|DOWN|NEUTRAL|MIXED", "magnitude": "LOW|MEDIUM|HIGH", "note": "brief note" },
    "Bonds":       { "direction": "UP|DOWN|NEUTRAL|MIXED", "magnitude": "LOW|MEDIUM|HIGH", "note": "brief note" },
    "FX":          { "direction": "UP|DOWN|NEUTRAL|MIXED", "magnitude": "LOW|MEDIUM|HIGH", "note": "brief note" },
    "Commodities": { "direction": "UP|DOWN|NEUTRAL|MIXED", "magnitude": "LOW|MEDIUM|HIGH", "note": "brief note" },
    "Crypto":      { "direction": "UP|DOWN|NEUTRAL|MIXED", "magnitude": "LOW|MEDIUM|HIGH", "note": "brief note" },
    "Rates":       { "direction": "UP|DOWN|NEUTRAL|MIXED", "magnitude": "LOW|MEDIUM|HIGH", "note": "brief note" }
  },
  "keyRisks":    ["risk 1", "risk 2"],
  "tradingIdeas":["idea 1", "idea 2"],
  "timeframe": "INTRADAY|SHORT_TERM|MEDIUM_TERM",
  "urgency":   "LOW|MEDIUM|HIGH|CRITICAL"
}

Summary object (must be last in array):
{
  "id": 999,
  "type": "SUMMARY",
  "overallSentiment": "BULLISH|BEARISH|NEUTRAL|MIXED",
  "marketRegime": "short descriptive phrase e.g. Risk-Off Macro Uncertainty",
  "topTheme": "one sentence describing the dominant macro theme right now",
  "tickerItems": ["SHORT ALERT 1", "SHORT ALERT 2", "SHORT ALERT 3", "SHORT ALERT 4", "SHORT ALERT 5"]
}

Start your entire response with [ and end with ]. No other text whatsoever.`;
}

// ─── Component ───────────────────────────────────────────────────────────────
export default function MarketIntelDashboard() {
  const [activeCategory, setActiveCategory] = useState("all");
  const [signals, setSignals]               = useState([]);
  const [loading, setLoading]               = useState(false);
  const [lastUpdated, setLastUpdated]       = useState(null);
  const [selectedSignal, setSelectedSignal] = useState(null);
  const [overallSentiment, setOverallSentiment] = useState(null);
  const [ticker, setTicker]                 = useState([]);
  const [statusText, setStatusText]         = useState("READY");
  const [cooldown, setCooldown]             = useState(0);
  const [errorMsg, setErrorMsg]             = useState("");
  const abortRef    = useRef(null);
  const cooldownRef = useRef(null);

  const startCooldown = () => {
    if (cooldownRef.current) clearInterval(cooldownRef.current);
    setCooldown(COOLDOWN_SECS);
    cooldownRef.current = setInterval(() => {
      setCooldown(c => {
        if (c <= 1) { clearInterval(cooldownRef.current); return 0; }
        return c - 1;
      });
    }, 1000);
  };

  const fetchSignals = useCallback(async () => {
    if (loading || cooldown > 0) return;

    const apiKey = import.meta.env.VITE_GEMINI_API_KEY;
    if (!apiKey) {
      setErrorMsg("No API key found — add VITE_GEMINI_API_KEY to your .env file");
      setStatusText("ERROR");
      return;
    }

    if (abortRef.current) abortRef.current.abort();
    abortRef.current = new AbortController();

    setLoading(true);
    setErrorMsg("");
    setStatusText("SCANNING...");

    try {
      const rawText   = await callGemini(apiKey, buildPrompt(activeCategory), abortRef.current.signal);
      const parsed    = parseSignals(rawText);
      const summary   = parsed.find(s => s.type === "SUMMARY");
      const signalItems = parsed.filter(s => s.type !== "SUMMARY");

      if (signalItems.length === 0) throw new Error("No signals parsed — please retry");

      setSignals(signalItems);
      setOverallSentiment(summary || null);
      setTicker(summary?.tickerItems || []);
      setLastUpdated(new Date());
      setStatusText("LIVE");
      setSelectedSignal(signalItems[0]);
      startCooldown();
    } catch (err) {
      if (err.name !== "AbortError") {
        setErrorMsg(err.message || "Unknown error");
        setStatusText("ERROR");
      }
    } finally {
      setLoading(false);
    }
  }, [activeCategory, loading, cooldown]);

  // ── Helpers ──────────────────────────────────────────────────────────────
  const cfg        = s => SENTIMENT_CONFIG[s] || SENTIMENT_CONFIG.NEUTRAL;
  const dirIcon    = d => ({ UP:"▲", DOWN:"▼", MIXED:"⟺", NEUTRAL:"—" }[d] || "—");
  const dirColor   = d => ({ UP:"#00ff9d", DOWN:"#ff4560", MIXED:"#9b59b6", NEUTRAL:"#555" }[d] || "#555");
  const magBar     = m => ({ HIGH:"███", MEDIUM:"██░", LOW:"█░░" }[m] || "░░░");
  const urgColor   = u => ({ CRITICAL:"#ff4560", HIGH:"#ff8c00", MEDIUM:"#ffc107", LOW:"#00ff9d" }[u] || "#888");
  const tfColor    = t => ({ INTRADAY:"#00d4ff", SHORT_TERM:"#ffc107", MEDIUM_TERM:"#9b59b6" }[t] || "#888");
  const canScan    = !loading && cooldown === 0;

  // ── Render ───────────────────────────────────────────────────────────────
  return (
    <div style={{ minHeight:"100vh", background:"#080c10", fontFamily:"'IBM Plex Mono','Courier New',monospace", color:"#c8d8e8", display:"flex", flexDirection:"column" }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600;700&family=Space+Grotesk:wght@700;800&display=swap');
        *{box-sizing:border-box;margin:0;padding:0}
        ::-webkit-scrollbar{width:4px;height:4px}
        ::-webkit-scrollbar-track{background:#0d1117}
        ::-webkit-scrollbar-thumb{background:#1e3a5a;border-radius:2px}
        .ticker-inner{display:inline-block;animation:ticker 55s linear infinite;white-space:nowrap}
        @keyframes ticker{0%{transform:translateX(100vw)}100%{transform:translateX(-100%)}}
        .pulse{animation:pulse 1.8s ease-in-out infinite}
        @keyframes pulse{0%,100%{opacity:1}50%{opacity:.25}}
        .sig-card{transition:transform .15s;cursor:pointer}
        .sig-card:hover{transform:translateX(3px)}
        .cat-btn{transition:color .15s;cursor:pointer;border:none;background:none;font-family:inherit}
        .grid-bg{
          background-image:
            linear-gradient(rgba(0,212,255,.022) 1px,transparent 1px),
            linear-gradient(90deg,rgba(0,212,255,.022) 1px,transparent 1px);
          background-size:40px 40px;
        }
        .scan-btn{transition:background .2s;cursor:pointer;font-family:inherit}
        .scan-btn:hover:not([disabled]){background:rgba(0,212,255,.12)!important}
      `}</style>

      {/* ── HEADER ── */}
      <div style={{ background:"#050810", borderBottom:"1px solid #0d1f35", padding:"10px 20px", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
        <div style={{ display:"flex", alignItems:"center", gap:6 }}>
          <span style={{ fontSize:16, fontWeight:700, letterSpacing:4, color:"#00d4ff" }}>MACRO</span>
          <span style={{ fontSize:16, fontWeight:700, letterSpacing:4, color:"#ff4560" }}>INTEL</span>
          <div style={{ marginLeft:8, fontSize:8, letterSpacing:2, padding:"2px 8px", border:"1px solid", borderColor: statusText==="LIVE"?"#00ff9d44":statusText==="ERROR"?"#ff456044":"#00d4ff33", color: statusText==="LIVE"?"#00ff9d":statusText==="ERROR"?"#ff4560":"#00d4ff66" }}>
            {loading ? <span className="pulse">● SCANNING</span> : statusText}
          </div>
          <div style={{ marginLeft:6, fontSize:7, color:"#2a4a5a", letterSpacing:1, padding:"2px 6px", border:"1px solid #0d2535" }}>
            GEMINI 2.5 FLASH · LIVE ANALYSIS
          </div>
        </div>
        {overallSentiment && <div style={{ fontSize:9, color:"#ffc107", letterSpacing:2 }}>{overallSentiment.marketRegime?.toUpperCase()}</div>}
        <div style={{ fontSize:8, color:"#1e2d3d", letterSpacing:1 }}>{lastUpdated ? `UPDATED ${lastUpdated.toLocaleTimeString()}` : "NO DATA"}</div>
      </div>

      {/* ── TICKER ── */}
      <div style={{ background:"#02070d", borderBottom:"1px solid #0a1520", padding:"5px 0", fontSize:9, letterSpacing:2, overflow:"hidden", minHeight:24 }}>
        {ticker.length > 0
          ? <div className="ticker-inner" style={{ color:"#3a6a80" }}>
              {[...ticker,...ticker].map((t,i) =>
                <span key={i} style={{ marginRight:60 }}><span style={{ color:"#ff4560" }}>◈</span> {t.toUpperCase()}</span>
              )}
            </div>
          : <div style={{ padding:"0 20px", color:"#151e28" }}>◈ MACROINTEL · REAL-TIME MACRO &amp; GEOPOLITICAL MARKET INTELLIGENCE · POWERED BY GEMINI 2.5 FLASH · LIVE ANALYSIS ◈</div>
        }
      </div>

      {/* ── CATEGORY TABS ── */}
      <div style={{ background:"#050810", borderBottom:"1px solid #0d1f35", padding:"7px 20px", display:"flex", gap:2, alignItems:"center", overflowX:"auto" }}>
        {CATEGORIES.map(cat => (
          <button key={cat.id} className="cat-btn"
            onClick={() => setActiveCategory(cat.id)}
            style={{ padding:"5px 13px", fontSize:9, letterSpacing:2, color: activeCategory===cat.id?"#00d4ff":"#2a3a4a", borderBottom: activeCategory===cat.id?"2px solid #00d4ff":"2px solid transparent", paddingBottom:3 }}>
            {cat.icon} {cat.label}
          </button>
        ))}
        <div style={{ marginLeft:"auto", display:"flex", alignItems:"center", gap:10, flexShrink:0 }}>
          {cooldown > 0 && <span style={{ fontSize:8, color:"#ffc10788", letterSpacing:1 }}>COOLDOWN {cooldown}s</span>}
          <button className="scan-btn" onClick={fetchSignals} disabled={!canScan}
            style={{ padding:"6px 18px", fontSize:9, letterSpacing:2, color: canScan?"#00d4ff":"#1e2d3d", border:`1px solid ${canScan?"#00d4ff33":"#0d1520"}`, background:"transparent", opacity: canScan?1:0.5 }}>
            {loading ? "⟳ SCANNING..." : cooldown>0 ? `⏱ WAIT ${cooldown}s` : "⟳ SCAN NOW"}
          </button>
        </div>
      </div>

      {/* ── ERROR BAR ── */}
      {errorMsg && (
        <div style={{ background:"rgba(255,69,96,.07)", borderBottom:"1px solid #ff456022", padding:"7px 20px", fontSize:9, color:"#ff4560", letterSpacing:1 }}>
          ⚠ {errorMsg.toUpperCase()}
        </div>
      )}

      {/* ── BODY ── */}
      <div style={{ flex:1, display:"flex", overflow:"hidden", minHeight:0 }}>

        {/* LEFT: signal list */}
        <div style={{ width:310, borderRight:"1px solid #0d1f35", overflowY:"auto", background:"#060a10", flexShrink:0 }}>
          {overallSentiment && !loading && (
            <div style={{ padding:"12px 15px", background:cfg(overallSentiment.overallSentiment).bg, borderBottom:`1px solid ${cfg(overallSentiment.overallSentiment).color}20` }}>
              <div style={{ fontSize:8, color:"#334", letterSpacing:2, marginBottom:3 }}>OVERALL SENTIMENT</div>
              <div style={{ fontSize:14, fontWeight:700, color:cfg(overallSentiment.overallSentiment).color, letterSpacing:3 }}>
                {cfg(overallSentiment.overallSentiment).short} {overallSentiment.overallSentiment}
              </div>
              {overallSentiment.topTheme && <div style={{ fontSize:9, color:"#556", marginTop:5, lineHeight:1.5 }}>{overallSentiment.topTheme}</div>}
            </div>
          )}

          {loading && (
            <div style={{ padding:"30px 16px" }}>
              <div style={{ fontSize:9, color:"#00d4ff", letterSpacing:3, textAlign:"center", marginBottom:16 }} className="pulse">SCANNING LIVE FEEDS</div>
              {[...Array(5)].map((_,i) => (
                <div key={i} style={{ height:65, background:"#0d1117", marginBottom:8, animation:`pulse ${1.2+i*.15}s ease-in-out infinite`, opacity:.15+i*.04 }} />
              ))}
            </div>
          )}

          {!loading && signals.length === 0 && (
            <div style={{ padding:"50px 20px", textAlign:"center" }}>
              <div style={{ fontSize:32, opacity:.05, marginBottom:12 }}>◈</div>
              <div style={{ fontSize:9, color:"#1a2530", letterSpacing:2, marginBottom:6 }}>NO SIGNALS LOADED</div>
              <div style={{ fontSize:8, color:"#111d26", marginBottom:18, letterSpacing:1 }}>PICK A CATEGORY &amp; SCAN</div>
              <button className="scan-btn" onClick={fetchSignals} disabled={!canScan}
                style={{ padding:"7px 18px", fontSize:9, letterSpacing:2, color:"#00d4ff", border:"1px solid #00d4ff33", background:"transparent" }}>
                ⟳ SCAN NOW
              </button>
            </div>
          )}

          {signals.map(sig => {
            const scfg  = cfg(sig.sentiment);
            const isSel = selectedSignal?.id === sig.id;
            return (
              <div key={sig.id} className="sig-card" onClick={() => setSelectedSignal(sig)}
                style={{ padding:"10px 14px", borderBottom:"1px solid #09121c", background: isSel?"#0a1520":"transparent", borderLeft: isSel?`2px solid ${scfg.color}`:"2px solid transparent" }}>
                <div style={{ display:"flex", justifyContent:"space-between", marginBottom:4 }}>
                  <span style={{ fontSize:7, letterSpacing:2, color:urgColor(sig.urgency), border:`1px solid ${urgColor(sig.urgency)}30`, padding:"1px 5px" }}>{sig.urgency}</span>
                  <span style={{ fontSize:9, color:scfg.color, fontWeight:700 }}>{scfg.short} {sig.sentiment}</span>
                </div>
                <div style={{ fontSize:10, color:"#b0c0d0", lineHeight:1.4, marginBottom:5, fontWeight:500 }}>{sig.headline}</div>
                <div style={{ display:"flex", gap:6, alignItems:"center" }}>
                  <span style={{ fontSize:7, color:"#2a5a78", background:"#0a1c2c", padding:"2px 5px", letterSpacing:1 }}>{sig.category?.replace("_"," ").toUpperCase()}</span>
                  <span style={{ fontSize:7, color:tfColor(sig.timeframe) }}>{sig.timeframe?.replace("_"," ")}</span>
                  <span style={{ marginLeft:"auto", fontSize:7, color:"#223" }}>{sig.confidence}%</span>
                </div>
              </div>
            );
          })}
        </div>

        {/* RIGHT: signal detail */}
        <div style={{ flex:1, overflowY:"auto", background:"#07090f" }} className="grid-bg">
          {!selectedSignal && (
            <div style={{ display:"flex", alignItems:"center", justifyContent:"center", height:"100%", flexDirection:"column", gap:8 }}>
              <div style={{ fontSize:36, opacity:.04 }}>◈</div>
              <div style={{ fontSize:9, color:"#111d26", letterSpacing:3 }}>{signals.length>0?"SELECT A SIGNAL":"PRESS SCAN NOW TO BEGIN"}</div>
            </div>
          )}

          {selectedSignal && (
            <div style={{ padding:"22px 26px", maxWidth:780 }}>
              {/* tags */}
              <div style={{ display:"flex", gap:8, marginBottom:10, flexWrap:"wrap" }}>
                <span style={{ fontSize:8, letterSpacing:2, color:urgColor(selectedSignal.urgency), border:`1px solid ${urgColor(selectedSignal.urgency)}40`, padding:"2px 8px" }}>⚡ {selectedSignal.urgency}</span>
                <span style={{ fontSize:8, letterSpacing:2, color:"#3a6a88", border:"1px solid #0d2035", padding:"2px 8px" }}>{selectedSignal.category?.replace("_"," ").toUpperCase()}</span>
                <span style={{ fontSize:8, letterSpacing:2, color:tfColor(selectedSignal.timeframe), border:`1px solid ${tfColor(selectedSignal.timeframe)}35`, padding:"2px 8px" }}>{selectedSignal.timeframe?.replace("_"," ")}</span>
              </div>

              {/* headline */}
              <h1 style={{ fontSize:19, fontFamily:"'Space Grotesk',sans-serif", fontWeight:800, color:"#ddeeff", lineHeight:1.35, marginBottom:12, letterSpacing:-.5 }}>
                {selectedSignal.headline}
              </h1>

              {/* sentiment bar */}
              <div style={{ display:"flex", alignItems:"center", gap:12, padding:"9px 13px", background:cfg(selectedSignal.sentiment).bg, border:`1px solid ${cfg(selectedSignal.sentiment).color}30`, marginBottom:16 }}>
                <div style={{ fontSize:20, fontWeight:700, color:cfg(selectedSignal.sentiment).color }}>{cfg(selectedSignal.sentiment).short}</div>
                <div>
                  <div style={{ fontSize:11, color:cfg(selectedSignal.sentiment).color, fontWeight:600, letterSpacing:2 }}>{selectedSignal.sentiment}</div>
                  <div style={{ fontSize:8, color:"#334" }}>CONFIDENCE {selectedSignal.confidence}%</div>
                </div>
                <div style={{ marginLeft:"auto", width:70, height:4, background:"#1a2535", borderRadius:2, overflow:"hidden" }}>
                  <div style={{ width:`${selectedSignal.confidence}%`, height:"100%", background:cfg(selectedSignal.sentiment).color }} />
                </div>
              </div>

              {/* summary + impact */}
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:12, marginBottom:14 }}>
                {[["WHAT HAPPENED", selectedSignal.summary],["MARKET IMPACT", selectedSignal.marketImpact]].map(([label, text]) => (
                  <div key={label} style={{ background:"#09101a", border:"1px solid #0c1b2c", padding:"13px" }}>
                    <div style={{ fontSize:8, color:"#2a5a78", letterSpacing:3, marginBottom:7 }}>{label}</div>
                    <div style={{ fontSize:11, color:"#8fa8bc", lineHeight:1.7 }}>{text}</div>
                  </div>
                ))}
              </div>

              {/* asset matrix */}
              <div style={{ background:"#09101a", border:"1px solid #0c1b2c", padding:"13px", marginBottom:14 }}>
                <div style={{ fontSize:8, color:"#2a5a78", letterSpacing:3, marginBottom:11 }}>ASSET CLASS IMPACT MATRIX</div>
                <div style={{ display:"grid", gridTemplateColumns:"repeat(3,1fr)", gap:8 }}>
                  {ASSET_CLASSES.map(asset => {
                    const imp = selectedSignal.assetImpacts?.[asset];
                    if (!imp) return null;
                    return (
                      <div key={asset} style={{ background:"#050810", border:"1px solid #0a1420", padding:"8px 10px" }}>
                        <div style={{ display:"flex", justifyContent:"space-between", marginBottom:3 }}>
                          <span style={{ fontSize:7, color:"#3a4a5a", letterSpacing:1 }}>{asset.toUpperCase()}</span>
                          <span style={{ fontSize:10, fontWeight:700, color:dirColor(imp.direction) }}>{dirIcon(imp.direction)}</span>
                        </div>
                        <div style={{ fontSize:8, color:dirColor(imp.direction), letterSpacing:1, marginBottom:3 }}>{magBar(imp.magnitude)} {imp.magnitude}</div>
                        <div style={{ fontSize:8, color:"#334", lineHeight:1.4 }}>{imp.note}</div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* risks + ideas */}
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:12, marginBottom:12 }}>
                <div style={{ background:"#09101a", border:"1px solid #ff456018", padding:"13px" }}>
                  <div style={{ fontSize:8, color:"#ff4560", letterSpacing:3, marginBottom:7 }}>⚠ KEY RISKS</div>
                  {(selectedSignal.keyRisks||[]).map((r,i) => (
                    <div key={i} style={{ fontSize:9, color:"#7a9aaa", lineHeight:1.6, padding:"3px 0", borderBottom:"1px solid #111a20", display:"flex", gap:7 }}>
                      <span style={{ color:"#ff456040" }}>›</span>{r}
                    </div>
                  ))}
                </div>
                <div style={{ background:"#09101a", border:"1px solid #00ff9d18", padding:"13px" }}>
                  <div style={{ fontSize:8, color:"#00ff9d", letterSpacing:3, marginBottom:7 }}>💡 TRADING IDEAS</div>
                  {(selectedSignal.tradingIdeas||[]).map((t,i) => (
                    <div key={i} style={{ fontSize:9, color:"#7a9aaa", lineHeight:1.6, padding:"3px 0", borderBottom:"1px solid #0a1510", display:"flex", gap:7 }}>
                      <span style={{ color:"#00ff9d40" }}>›</span>{t}
                    </div>
                  ))}
                </div>
              </div>

              <div style={{ fontSize:7, color:"#151e28", letterSpacing:1, textAlign:"center", paddingTop:4 }}>
                NOT FINANCIAL ADVICE · FOR INFORMATIONAL PURPOSES ONLY · ALWAYS DO YOUR OWN RESEARCH
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
