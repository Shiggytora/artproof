/* ArtProof web app – plain JavaScript + ethers.js v6 */
(() => {
  "use strict";

  const CFG = window.ARTPROOF_CONFIG;
  const { ethers } = window;

  const ABI = [
    "function certificationFee() view returns (uint256)",
    "function SALE_FEE_BPS() view returns (uint256)",
    "function totalArtworks() view returns (uint256)",
    "function owner() view returns (address)",
    "function ownerOf(uint256) view returns (address)",
    "function getArtwork(uint256) view returns (tuple(string title, string artistName, address artistWallet, string imageURL, bytes32 docHash, uint8 status, address attestedBy, bytes32 reportHash, uint64 registeredAt, uint64 attestedAt, string flagReason))",
    "function getOwnerHistory(uint256) view returns (address[])",
    "function offers(uint256) view returns (address buyer, uint256 price)",
    "function isTrusted(uint256) view returns (bool)",
    "function isExpert(address) view returns (bool)",
    "function isArtist(address) view returns (bool)",
    "function displayName(address) view returns (string)",
    "function votingPower(address) view returns (uint256)",
    "function totalVotingPower() view returns (uint256)",
    "function getMembers() view returns (address[])",
    "function proposalCount() view returns (uint256)",
    "function getProposal(uint256) view returns (tuple(uint8 action, address target, string name, address proposer, uint256 yes, uint256 no, uint64 deadline, bool executed))",
    "function hasVoted(uint256, address) view returns (bool)",
    "function treasury() view returns (uint256)",
    "function register(string title, string artistName, string imageURL, bytes32 docHash) payable returns (uint256)",
    "function authenticate(uint256 id, bytes32 reportHash)",
    "function flag(uint256 id, string reason)",
    "function createOffer(uint256 id, address buyer, uint256 price)",
    "function cancelOffer(uint256 id)",
    "function buy(uint256 id) payable",
    "function gift(uint256 id, address to)",
    "function propose(uint8 action, address target, string name) returns (uint256)",
    "function vote(uint256 pid, bool support)",
    "function addMember(address member, uint256 votes)",
    "function withdraw()"
  ];

  const ACTIONS = ["Approve a new expert", "Remove an expert", "Approve a new artist", "Remove an artist"];
  const ZERO = ethers.ZeroAddress;
  const NO_FILE = ethers.ZeroHash;

  // Accept the address in any letter case and ignore stray spaces
  const ADDR = String(CFG.CONTRACT_ADDRESS || "").trim().toLowerCase();
  const CONFIGURED = ethers.isAddress(ADDR);

  const readProvider = new ethers.JsonRpcProvider(CFG.RPC_URL, CFG.CHAIN_ID, { staticNetwork: true });
  const reader = new ethers.Contract(CONFIGURED ? ADDR : ZERO, ABI, readProvider);

  const state = { account: null, signer: null, roles: {}, names: {}, tab: "verify" };
  const view = document.getElementById("view");

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "");
  const same = (a, b) => a && b && a.toLowerCase() === b.toLowerCase();
  const eth = (wei) => {
    const s = ethers.formatEther(wei);
    return (s.endsWith(".0") ? s.slice(0, -2) : s) + " ETH";
  };
  const date = (ts) => (Number(ts) ? new Date(Number(ts) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "–");
  const appUrl = () => location.origin + location.pathname;

  async function nameOf(addr, role = "Private owner") {
    if (!addr || addr === ZERO) return "–";
    const key = addr.toLowerCase();
    if (!(key in state.names)) {
      try { state.names[key] = await reader.displayName(addr); } catch { state.names[key] = ""; }
    }
    const n = state.names[key];
    const you = same(addr, state.account) ? " (you)" : "";
    if (n) return esc(n) + you;
    if (you) return "You";
    return `${role} <span class="muted small" title="${esc(addr)}">${short(addr)}</span>`;
  }

  async function fileFingerprint(input) {
    const f = input && input.files && input.files[0];
    if (!f) return NO_FILE;
    const buf = new Uint8Array(await f.arrayBuffer());
    return ethers.keccak256(buf);
  }

  function statusInfo(a, trusted) {
    const s = Number(a.status);
    if (s === 2) return { cls: "bad", pill: "Reported", mark: "!" };
    if (s === 1 && trusted) return { cls: "ok", pill: "Authenticated", mark: "✓" };
    if (s === 1) return { cls: "warn", pill: "Authentication outdated", mark: "!" };
    return { cls: "wait", pill: "Awaiting authentication", mark: "…" };
  }

  function friendlyError(e) {
    const raw = e?.info?.error?.message || e?.shortMessage || e?.reason || e?.message || String(e);
    if (e?.code === "ACTION_REJECTED" || /user rejected|denied/i.test(raw)) return "You cancelled the request in MetaMask. Nothing was changed.";
    if (/insufficient funds/i.test(raw)) return "This wallet does not have enough test ETH. Get some from a faucet or ask your team.";
    const m = raw.match(/reverted with reason string ['"](.+?)['"]/) || raw.match(/execution reverted: "?([^"]+)"?/) || raw.match(/reason="([^"]+)"/);
    if (e?.reason) return e.reason;
    if (m) return m[1];
    return raw.length > 180 ? raw.slice(0, 180) + "…" : raw;
  }

  /** App-styled confirmation dialog. Resolves true when the user confirms. */
  function confirmDialog(title, text, okLabel, danger) {
    const d = document.getElementById("dlg");
    $("#dlg-t").textContent = title;
    $("#dlg-p").textContent = text;
    const ok = $("#dlg-ok");
    ok.textContent = okLabel;
    ok.className = "btn " + (danger ? "danger" : "accent");
    return new Promise((resolve) => {
      d.onclose = () => resolve(d.returnValue === "ok");
      d.returnValue = "";
      d.showModal();
      ok.focus();
    });
  }

  /** Replaces the browser's default file picker with one in the app's style. */
  function upgradeFileInputs(root) {
    root.querySelectorAll('input[type=file]:not([data-up])').forEach((inp) => {
      inp.dataset.up = "1";
      const wrap = document.createElement("label");
      wrap.className = "file";
      if (inp.id) wrap.htmlFor = inp.id;
      inp.parentNode.insertBefore(wrap, inp);
      wrap.appendChild(inp);
      wrap.insertAdjacentHTML("beforeend", '<span class="btn ghost sm" aria-hidden="true">Choose file</span><span class="fname">No file chosen</span>');
      inp.addEventListener("change", () => {
        const f = inp.files && inp.files[0];
        $(".fname", wrap).textContent = f ? f.name : "No file chosen";
        wrap.classList.toggle("has", !!f);
      });
    });
  }
  new MutationObserver(() => upgradeFileInputs(view)).observe(view, { childList: true, subtree: true });

  // ------------------------------------------------------------------
  // Status toast
  // ------------------------------------------------------------------
  const toastEl = document.getElementById("toast");
  let toastTimer;
  function toast(html, kind = "busy", ms = 0) {
    clearTimeout(toastTimer);
    toastEl.className = "show" + (kind === "error" ? " error" : kind === "done" ? " done" : "");
    toastEl.innerHTML = (kind === "busy" ? '<div class="spin"></div>' : "") + `<div>${html}</div>` + (kind !== "busy" ? '<button class="x" aria-label="Close">×</button>' : "");
    const x = $(".x", toastEl);
    if (x) x.onclick = () => (toastEl.className = "");
    if (ms) toastTimer = setTimeout(() => (toastEl.className = ""), ms);
  }

  /** Runs a transaction with clear feedback at every step. */
  async function send(label, fn, onDone) {
    if (!state.signer) { await connect(); if (!state.signer) return false; }
    try {
      toast(`Please confirm “${esc(label)}” in MetaMask…`);
      const tx = await fn(new ethers.Contract(ADDR, ABI, state.signer));
      toast("Saving on the blockchain. This usually takes 10–30 seconds…");
      await tx.wait();
      toast(`Done: ${esc(label)}. <a href="${CFG.EXPLORER}/tx/${tx.hash}" target="_blank" rel="noopener">View receipt</a>`, "done", 9000);
      await loadRoles();
      if (onDone) onDone(); else render();
      return true;
    } catch (e) {
      toast(esc(friendlyError(e)), "error");
      return false;
    }
  }

  // ------------------------------------------------------------------
  // Wallet
  // ------------------------------------------------------------------
  async function connect() {
    if (!window.ethereum) {
      toast('To make changes you need the MetaMask browser extension. <a href="https://metamask.io/download/" target="_blank" rel="noopener">Get MetaMask</a>. Checking artworks works without it.', "error");
      return;
    }
    try {
      await window.ethereum.request({ method: "eth_requestAccounts" });
      await ensureNetwork();
      const bp = new ethers.BrowserProvider(window.ethereum);
      state.signer = await bp.getSigner();
      state.account = await state.signer.getAddress();
      await loadRoles();
      render();
    } catch (e) {
      toast(esc(friendlyError(e)), "error");
    }
  }

  async function ensureNetwork() {
    const hex = "0x" + CFG.CHAIN_ID.toString(16);
    const current = await window.ethereum.request({ method: "eth_chainId" });
    if (current === hex) return;
    try {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
    } catch (e) {
      throw new Error(`Please switch MetaMask to the ${CFG.CHAIN_NAME} test network.`);
    }
  }

  async function loadRoles() {
    state.roles = {};
    if (!state.account || !CONFIGURED) return;
    const a = state.account;
    const [expert, artist, votes, owner, name] = await Promise.all([
      reader.isExpert(a), reader.isArtist(a), reader.votingPower(a), reader.owner(), reader.displayName(a)
    ]);
    state.roles = { expert, artist, member: votes > 0n, votes, admin: same(owner, a), name };
    state.names[a.toLowerCase()] = name;
  }

  function renderWallet() {
    const w = document.getElementById("wallet");
    if (!state.account) {
      w.innerHTML = '<button class="btn sm" id="connect">Connect wallet</button>';
      $("#connect").onclick = connect;
    } else {
      const r = state.roles, tags = [];
      if (r.admin) tags.push("Admin");
      if (r.expert) tags.push("Expert");
      if (r.artist) tags.push("Artist");
      if (r.member) tags.push("Community member");
      w.innerHTML = `<div class="who"><b>${r.name ? esc(r.name) : short(state.account)}</b><span>${tags.join(", ") || "Your wallet"}</span></div><button class="btn ghost sm" id="switch" title="Choose another MetaMask account"><span class="nav-long">Switch account</span><span class="nav-short">Switch</span></button>`;
      $("#switch").onclick = switchAccount;
    }
    $("#nav-expert").classList.toggle("hidden", !(state.roles.expert || state.roles.artist));
  }

  /** Opens MetaMask's account picker, so more accounts can be connected and one chosen. */
  async function switchAccount() {
    try {
      toast("Choose the account in MetaMask and click Connect / Confirm…");
      await window.ethereum.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
      state.account = null; state.signer = null;
      await connect();
      toast("Switched account.", "done", 2500);
    } catch (e) {
      toast(esc(friendlyError(e)), "error");
    }
  }

  if (window.ethereum) {
    window.ethereum.on?.("accountsChanged", (accs) => {
      state.account = null; state.signer = null;
      if (!accs || !accs.length) { state.roles = {}; render(); return; }
      connect();
    });
    window.ethereum.on?.("chainChanged", () => location.reload());
  }

  // ------------------------------------------------------------------
  // Data
  // ------------------------------------------------------------------
  async function loadArtwork(id) {
    const [a, owner, trusted, offer, history] = await Promise.all([
      reader.getArtwork(id), reader.ownerOf(id), reader.isTrusted(id), reader.offers(id), reader.getOwnerHistory(id)
    ]);
    return { id: Number(id), a, owner, trusted, offer: { buyer: offer[0], price: offer[1] }, history };
  }

  async function loadAll() {
    const n = Number(await reader.totalArtworks());
    const ids = Array.from({ length: n }, (_, i) => i + 1);
    return Promise.all(ids.map(loadArtwork));
  }

  // ------------------------------------------------------------------
  // Views
  // ------------------------------------------------------------------
  const params = new URLSearchParams(location.search);

  function setTab(tab) {
    state.tab = tab;
    document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("active", a.dataset.tab === tab));
  }

  async function render() {
    renderWallet();
    if (!CONFIGURED) {
      view.innerHTML = `<div class="notice"><b>Setup needed:</b> open <code>config.js</code> and paste the contract address from Remix.</div>`;
      return;
    }
    const tab = (location.hash || "#verify").slice(1);
    setTab(tab);
    view.innerHTML = '<div class="loading"><div class="spin"></div>Loading from the blockchain…</div>';
    try {
      if (params.get("buy") && tab === "verify") return await renderBuy(params.get("buy"));
      if (tab === "mine") return await renderMine();
      if (tab === "expert") return await renderExpert();
      if (tab === "community") return await renderCommunity();
      return await renderVerify(params.get("id"));
    } catch (e) {
      console.error(e);
      view.innerHTML = `<div class="notice">Could not load data from the blockchain. Check your internet connection and the contract address in <code>config.js</code>.<br><span class="small">${esc(friendlyError(e))}</span></div>`;
    }
  }
  window.addEventListener("hashchange", render);

  function needWallet(title, text) {
    view.innerHTML = `<h1>${title}</h1><p class="lead">${text}</p><button class="btn accent" id="cw">Connect wallet</button>`;
    $("#cw").onclick = connect;
  }

  // ---------- Verify ----------
  /** The artwork as it hangs on the wall: photo if there is one, otherwise a blank canvas. */
  function artImage(a, id, big) {
    if (a.imageURL) return `<img src="${esc(a.imageURL)}" alt="Photo of ${esc(a.title)}" onerror="this.outerHTML='<div class=&quot;blank&quot;>${big ? "Photo unavailable" : ""}</div>'">`;
    return `<div class="blank">${big ? "No photo provided" : id ? "No. " + id : ""}</div>`;
  }

  function seal(cls) {
    const c = { ok: "var(--auth)", bad: "var(--flag)", warn: "var(--warn)", wait: "#8a8a8a" }[cls];
    const inner = cls === "ok" ? '<path d="M15 23.5l5.5 5.5L32 17.5" fill="none" stroke-width="2.6"/>'
      : cls === "wait" ? '<path d="M23 15v9l6 4" fill="none" stroke-width="2.4"/>'
      : '<path d="M23 14v12M23 30.5v1.5" fill="none" stroke-width="2.8"/>';
    return `<svg class="seal" viewBox="0 0 46 46" aria-hidden="true" stroke="${c}" stroke-linecap="round" stroke-linejoin="round"><circle cx="23" cy="23" r="21" fill="none" stroke-width="1.4"/><circle cx="23" cy="23" r="17" fill="none" stroke-width=".8" stroke-dasharray="1.5 2.5"/>${inner}</svg>`;
  }

  async function renderVerify(id) {
    view.innerHTML = `
      <section class="hero${id ? " compact" : ""}">
        <h1>${id ? "Verify a certificate" : "Provenance you can prove."}</h1>
        <p class="lead">Every artwork registered with ArtProof has a public certificate: who confirmed it is genuine, and everyone who has owned it. Enter the number from the label, or scan its QR code.</p>
        <form class="search" id="sform" role="search">
          <input type="text" id="sid" inputmode="numeric" placeholder="Certificate number" value="${esc(id || "")}" aria-label="Certificate number" autocomplete="off">
          <button class="btn">Verify</button>
        </form>
      </section>
      <div id="result"></div>`;
    $("#sform").onsubmit = (ev) => {
      ev.preventDefault();
      const v = $("#sid").value.trim();
      history.replaceState(null, "", v ? `?id=${encodeURIComponent(v)}#verify` : "#verify");
      showCertificate(v);
    };
    if (id) return showCertificate(id);
    const res = $("#result");
    const n = Number(await reader.totalArtworks());
    let recent = "";
    if (n) {
      const ids = []; for (let i = n; i >= Math.max(1, n - 7); i--) ids.push(i);
      const items = await Promise.all(ids.map(async (i) => { const [a, t] = await Promise.all([reader.getArtwork(i), reader.isTrusted(i)]); return { i, a, st: statusInfo(a, t) }; }));
      recent = `<h2>Recently registered</h2><div class="lots">${items.map(({ i, a, st }) => `
        <a class="lot" href="?id=${i}#verify">
          <div class="mat">${artImage(a, i)}</div>
          <span class="work-title">${esc(a.title)}</span>
          <span class="artist">${esc(a.artistName || "Artist unknown")}</span>
          <span class="pill ${st.cls}">${st.pill}</span>
        </a>`).join("")}</div>`;
    }
    if (!res.isConnected) return;
    res.innerHTML = `
      <div class="steps3">
        <div><b>1</b><h3>The owner registers</h3><p>The owner of a painting creates its certificate, with a number and a QR code for the label.</p></div>
        <div><b>2</b><h3>An expert authenticates</h3><p>An expert approved by the ArtProof community examines the work and confirms it is genuine.</p></div>
        <div><b>3</b><h3>Anyone verifies</h3><p>Before paying, a buyer scans the label and sees the authentication and every past owner.</p></div>
      </div>${recent}`;
  }

  async function showCertificate(id) {
    const box = $("#result");
    const n = Number(await reader.totalArtworks());
    if (!box || !box.isConnected) return;
    if (!/^\d+$/.test(String(id)) || Number(id) < 1 || Number(id) > n) {
      box.innerHTML = `<div style="margin-top:40px;max-width:620px"><div class="banner bad">${seal("bad")}<div><span class="t">No certificate with number “${esc(id)}”</span><span class="sub">Check the number on the label. ${n ? `Certificates are numbered 1 to ${n}.` : "No artworks have been registered yet."}</span></div></div></div>`;
      return;
    }
    box.innerHTML = `<div class="loading"><div class="spin"></div>Loading certificate…</div>`;
    const d = await loadArtwork(id);
    if (!box.isConnected) return;
    const a = d.a, st = statusInfo(a, d.trusted);
    const attester = await nameOf(a.attestedBy);
    let headline, sub;
    if (st.cls === "ok") { headline = "Confirmed authentic"; sub = `Authenticated by ${attester} on ${date(a.attestedAt)}.`; }
    else if (st.cls === "warn") { headline = "Authentication no longer valid"; sub = `Authenticated by ${attester}, who is no longer an approved expert. Ask for a new examination before buying.`; }
    else if (st.cls === "bad") { headline = "Reported by an expert"; sub = `Reason given: “${esc(a.flagReason)}”. Do not buy this work without further checks.`; }
    else { headline = "Awaiting authentication"; sub = "The owner has registered this work. No approved expert has examined it yet."; }

    const hist = [];
    for (let i = 0; i < d.history.length; i++) {
      const last = i === d.history.length - 1;
      const note = i === 0 && last ? "Registered it, current owner" : i === 0 ? "Registered it" : last ? "Current owner" : "";
      hist.push(`<li><span>${await nameOf(d.history[i])}</span><span class="note">${note}</span></li>`);
    }
    const link = `${appUrl()}?id=${d.id}#verify`;
    const qr = qrcode(0, "M"); qr.addData(link); qr.make();
    if (!box.isConnected) return;

    box.innerHTML = `
      <article class="cert">
        <div class="mat">${artImage(a, d.id, true)}</div>
        <div>
          <p class="lotno">Certificate No. ${d.id}</p>
          <h1 class="work-title">${esc(a.title)}</h1>
          <p class="artist">${esc(a.artistName || "Artist unknown")}${a.artistWallet !== ZERO ? ", registered by the artist" : ""}</p>
          <div class="banner ${st.cls}">${seal(st.cls)}<div><span class="t">${headline}</span><span class="sub">${sub}</span></div></div>
          <dl class="facts">
            <dt>Current owner</dt><dd>${await nameOf(d.owner)}</dd>
            <dt>Registered</dt><dd>${date(a.registeredAt)}</dd>
            <dt>Ownership documents</dt><dd>${a.docHash === NO_FILE ? "None on file" : "On file"}</dd>
            <dt>Expert report</dt><dd>${a.reportHash === NO_FILE ? "None on file" : "On file"}</dd>
          </dl>
          <h2>Provenance</h2>
          <ol class="history">${hist.join("")}</ol>
          ${a.docHash !== NO_FILE || a.reportHash !== NO_FILE ? `
          <div class="doccheck">
            <label for="cmp">Check a document</label>
            <p style="margin:0 0 14px">Has the seller sent you an invoice or an expert report? Choose the file to see whether it is the one stored with this certificate. It stays on your computer.</p>
            <input type="file" id="cmp">
            <div id="cmpres"></div>
          </div>` : ""}
          <div class="label-block">
            <img src="${qr.createDataURL(4, 1)}" alt="QR code linking to this certificate">
            <div>
              Print this code on the artwork's label. Scanning it opens this page.
              <div class="actions"><button class="btn ghost sm" id="copy">Copy link</button><a class="btn ghost sm" href="${CFG.EXPLORER}/nft/${ADDR}/${d.id}" target="_blank" rel="noopener">Public record on Etherscan</a></div>
            </div>
          </div>
        </div>
      </article>`;
    $("#copy").onclick = async () => { try { await navigator.clipboard.writeText(link); toast("Link copied.", "done", 2500); } catch { prompt("Copy this link:", link); } };
    const cmp = $("#cmp");
    if (cmp) cmp.onchange = async () => {
      const h = await fileFingerprint(cmp);
      const ok = h !== NO_FILE && (h === a.docHash || h === a.reportHash);
      const which = h === a.reportHash ? "the expert report" : "the ownership documents";
      $("#cmpres").innerHTML = ok ? `<div class="match yes">This file matches ${which} stored with the certificate.</div>` : `<div class="match no">This file does not match the documents stored with the certificate.</div>`;
    };
  }

  // ---------- Buy page (opened from the seller's link) ----------
  async function renderBuy(id) {
    const d = await loadArtwork(id);
    const st = statusInfo(d.a, d.trusted);
    const hasOffer = d.offer.buyer !== ZERO;
    const forMe = hasOffer && same(d.offer.buyer, state.account);
    view.innerHTML = `
      <div class="grid2" style="grid-template-columns:minmax(0,.8fr) minmax(0,1fr)">
        <div class="mat" style="aspect-ratio:4/5;margin:0">${artImage(d.a, d.id, true)}</div>
        <div>
          <p class="lotno">Private sale, certificate No. ${d.id}</p>
          <h1 class="work-title">${esc(d.a.title)}</h1>
          <p class="artist" style="font-size:19px;margin:6px 0 14px">${esc(d.a.artistName || "Artist unknown")}</p>
          <p style="margin:0 0 28px"><span class="pill ${st.cls}">${st.pill}</span></p>
          <div id="buybox"></div>
          <p style="margin-top:22px"><a href="?id=${d.id}#verify">Read the full certificate first</a></p>
        </div>
      </div>`;
    const box = $("#buybox");
    if (!hasOffer) { box.innerHTML = `<p>This offer is no longer open. The seller may have cancelled it, or the artwork was already sold.</p>`; return; }
    const seller = await nameOf(d.owner);
    const fee = (d.offer.price * 100n) / 10000n;
    box.innerHTML = `
      <dl class="facts">
        <dt>Seller</dt><dd>${seller}</dd>
        <dt>Price</dt><dd><b>${eth(d.offer.price)}</b></dd>
        <dt>Included ArtProof fee</dt><dd>${eth(fee)}</dd>
        <dt>Offer is for</dt><dd>${await nameOf(d.offer.buyer)}</dd>
      </dl>
      <p class="small muted" style="margin:18px 0">When you pay, the money goes to the seller and the certificate moves to your wallet in the same moment. Neither side can cheat.</p>
      ${!state.account ? '<button class="btn accent" id="cw">Connect wallet to buy</button>'
        : forMe ? `<button class="btn accent" id="buy">Buy for ${eth(d.offer.price)}</button>`
        : `<div class="notice" style="margin:0">This offer was made to a different wallet. Switch to the right account in MetaMask.</div>`}`;
    if ($("#cw")) $("#cw").onclick = connect;
    if ($("#buy")) $("#buy").onclick = async () => {
      await send("Buy certificate", (c) => c.buy(d.id, { value: d.offer.price }), () => {
        history.replaceState(null, "", `?id=${d.id}#verify`);
        params.delete("buy"); params.set("id", d.id);
        render();
      });
    };
  }

  // ---------- My artworks ----------
  async function renderMine() {
    if (!state.account) return needWallet("My collection", "Register the artworks you own, sell them or pass them on. Connect your wallet to start.");
    const [all, fee] = await Promise.all([loadAll(), reader.certificationFee()]);
    const mine = all.filter((d) => same(d.owner, state.account));
    const offersForMe = all.filter((d) => same(d.offer.buyer, state.account));

    view.innerHTML = `
      <h1>My collection</h1>
      <p class="lead">Every artwork you register receives a certificate with its own number and a QR code for its label.</p>
      <div id="offers"></div>
      <div class="grid2">
        <div>
          <h2 style="margin-top:0">Your works</h2>
          <div id="mylist"></div>
        </div>
        <div>
          <form class="panel tint" id="reg">
            <h3>Register an artwork</h3>
            <label for="r-title">Title</label>
            <input type="text" id="r-title" placeholder="e.g. Sunset over Kingston" required>
            ${state.roles.artist ? `<p class="hint">You are a verified artist, so this work is registered under your name: <b>${esc(state.roles.name)}</b>. You can authenticate it yourself in the Expert desk.</p>`
              : `<label for="r-artist">Artist</label><input type="text" id="r-artist" placeholder="Name of the artist, or leave empty if unknown">`}
            <label for="r-img">Photo link <span class="opt">(optional)</span></label>
            <input type="text" id="r-img" placeholder="https://…">
            <label for="r-doc">Proof of ownership <span class="opt">(optional)</span></label>
            <input type="file" id="r-doc">
            <p class="hint">For example an invoice or a gallery receipt. The file stays on your computer; only a digital fingerprint is saved, so you can prove later that this exact document belongs to the certificate.</p>
            <p class="small" style="margin:16px 0 10px">Registration fee: <b>${eth(fee)}</b>, paid automatically. Half of it goes to the expert who authenticates the work.</p>
            <button class="btn accent">Register artwork</button>
          </form>
        </div>
      </div>`;

    if (offersForMe.length) {
      const items = [];
      for (const d of offersForMe) items.push(`<div class="card"><div class="thumb">${artImage(d.a)}</div><div class="body"><div class="top"><div><h3>${esc(d.a.title)}</h3><div class="num">Offered to you by ${await nameOf(d.owner)} for ${eth(d.offer.price)}</div></div></div><div class="actions"><a class="btn sm" href="?buy=${d.id}#verify">Review and buy</a></div></div></div>`);
      $("#offers").innerHTML = `<h2 style="margin-top:0">Offers for you</h2><div class="cards" style="margin-bottom:48px">${items.join("")}</div>`;
    }

    const list = $("#mylist");
    if (!mine.length) list.innerHTML = `<div class="empty"><b>You don't own any registered artworks yet.</b>Use the form to register your first one.</div>`;
    else {
      const cards = [];
      for (const d of mine) {
        const st = statusInfo(d.a, d.trusted);
        const offer = d.offer.buyer !== ZERO ? `<div class="offerbox">Offered to ${await nameOf(d.offer.buyer)} for <b>${eth(d.offer.price)}</b>. Send the buyer this link:
            <div class="linkbox"><input type="text" readonly value="${appUrl()}?buy=${d.id}#verify"><button type="button" class="btn ghost sm" data-copy="${appUrl()}?buy=${d.id}#verify">Copy</button></div></div>` : "";
        cards.push(`
          <div class="card" data-id="${d.id}">
            <div class="thumb">${artImage(d.a)}</div>
            <div class="body">
            <div class="top"><div><h3>${esc(d.a.title)}</h3><div class="num">${esc(d.a.artistName || "Artist unknown")}, certificate No. ${d.id}</div></div><span class="pill ${st.cls}">${st.pill}</span></div>
            ${offer}
            <div class="actions">
              <a class="btn ghost sm" href="?id=${d.id}#verify">View certificate</a>
              ${Number(d.a.status) !== 2 ? `<button class="btn ghost sm" data-act="sell">Sell</button>` : ""}
              <button class="btn ghost sm" data-act="gift">Give away</button>
              ${d.offer.buyer !== ZERO ? `<button class="btn danger sm" data-act="cancel">Cancel offer</button>` : ""}
            </div>
            <div class="slot"></div>
            </div>
          </div>`);
      }
      list.innerHTML = `<div class="cards">${cards.join("")}</div>`;
    }

    view.querySelectorAll("[data-copy]").forEach((b) => (b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copy); toast("Link copied. Send it to the buyer.", "done", 3000); } catch { prompt("Copy this link:", b.dataset.copy); } }));

    view.querySelectorAll(".card[data-id] [data-act]").forEach((btn) => {
      btn.onclick = () => {
        const card = btn.closest(".card"), id = Number(card.dataset.id), slot = $(".slot", card), act = btn.dataset.act;
        if (act === "cancel") return send("Cancel offer", (c) => c.cancelOffer(id));
        if (act === "sell") {
          slot.innerHTML = `<form class="inline-form">
            <label for="to-${id}">Buyer's wallet address</label><input type="text" id="to-${id}" name="to" placeholder="0x…" autocomplete="off" required>
            <label for="price-${id}">Price in ETH</label><input type="text" id="price-${id}" name="price" inputmode="decimal" placeholder="e.g. 0.005" autocomplete="off" required>
            <p class="hint">The buyer pays this price through ArtProof. You receive 99%, ArtProof keeps 1%.</p>
            <div class="actions" style="margin-top:10px"><button class="btn accent sm">Create offer</button><button type="button" class="btn ghost sm" data-close>Cancel</button></div></form>`;
        } else {
          slot.innerHTML = `<form class="inline-form">
            <label for="to-${id}">Receiver's wallet address</label><input type="text" id="to-${id}" name="to" placeholder="0x…" autocomplete="off" required>
            <p class="hint">For gifts and inheritance. Free of charge. The certificate moves to the receiver right away and cannot be taken back.</p>
            <div class="actions" style="margin-top:10px"><button class="btn accent sm">Give away</button><button type="button" class="btn ghost sm" data-close>Cancel</button></div></form>`;
        }
        $("[data-close]", slot).onclick = () => (slot.innerHTML = "");
        $("input", slot).focus();
        $("form", slot).onsubmit = async (ev) => {
          ev.preventDefault();
          const to = ev.target.to.value.trim();
          if (!ethers.isAddress(to)) return toast("That doesn't look like a wallet address. It should start with 0x and have 42 characters.", "error");
          if (act === "sell") {
            let price;
            try { price = ethers.parseEther(ev.target.price.value.trim().replace(",", ".")); } catch { return toast("Please enter the price as a number, e.g. 0.005", "error"); }
            if (price <= 0n) return toast("Please enter a price above 0.", "error");
            await send("Create offer", (c) => c.createOffer(id, to, price));
          } else {
            if (!(await confirmDialog("Give this certificate away?", "The certificate moves to the receiver right away. This cannot be undone.", "Give away", true))) return;
            await send("Give away", (c) => c.gift(id, to));
          }
        };
      };
    });

    $("#reg").onsubmit = async (ev) => {
      ev.preventDefault();
      const title = $("#r-title").value.trim();
      const artist = $("#r-artist") ? $("#r-artist").value.trim() : "";
      const img = $("#r-img").value.trim();
      const docHash = await fileFingerprint($("#r-doc"));
      await send("Register artwork", (c) => c.register(title, artist, img, docHash, { value: fee }));
    };
  }

  // ---------- Expert desk ----------
  async function renderExpert() {
    if (!state.account) return needWallet("Expert desk", "For approved experts and verified artists. Connect your wallet to see artworks waiting for you.");
    const r = state.roles;
    if (!r.expert && !r.artist) {
      view.innerHTML = `<h1>Expert desk</h1><p class="lead">This area is for experts and artists approved by the ArtProof community. Your wallet is not approved yet. A community member can propose you on the Community page.</p>`;
      return;
    }
    const all = await loadAll();
    const waiting = all.filter((d) => Number(d.a.status) === 0 && (
      (r.expert && !same(d.owner, state.account)) || (r.artist && same(d.a.artistWallet, state.account))));

    view.innerHTML = `
      <h1>Expert desk</h1>
      <p class="lead">${r.expert ? "Examine registered works and confirm the ones that are genuine. For each authentication you receive half of the registration fee." : "As a verified artist you can authenticate your own works."}</p>
      <h2>Awaiting authentication</h2>
      <div id="wait"></div>
      ${r.expert ? `
      <h2>Report a forgery or theft</h2>
      <form class="panel tint" id="flagf" style="max-width:560px">
        <p class="small" style="margin-top:0">If you find evidence that an artwork is forged or stolen, report it. Buyers will see a warning and the artwork can no longer be sold.</p>
        <label for="f-id">Certificate number</label><input type="text" id="f-id" name="id" inputmode="numeric" autocomplete="off" required>
        <label for="f-reason">Reason</label><input type="text" id="f-reason" name="reason" placeholder="e.g. Suspected forgery: signature does not match" autocomplete="off" required>
        <div style="margin-top:14px"><button class="btn danger">Report artwork</button></div>
      </form>` : ""}`;

    const wait = $("#wait");
    if (!waiting.length) wait.innerHTML = `<div class="empty">Nothing waiting for you right now.</div>`;
    else {
      const cards = [];
      for (const d of waiting) cards.push(`
        <div class="card" data-id="${d.id}">
          <div class="thumb">${artImage(d.a)}</div>
          <div class="body">
          <div class="top"><div><h3>${esc(d.a.title)}</h3><div class="num">${esc(d.a.artistName || "Artist unknown")}, certificate No. ${d.id}</div><div class="num">Owner: ${await nameOf(d.owner)}. Registered ${date(d.a.registeredAt)}.</div></div></div>
          <form class="inline-form">
            <label for="rep-${d.id}">Your expert report <span class="opt">(optional)</span></label><input type="file" id="rep-${d.id}" name="report">
            <p class="hint">The file stays on your computer; only its fingerprint is saved with the certificate.</p>
            <div class="actions" style="margin-top:10px"><button class="btn accent sm">Confirm authentic</button><a class="btn ghost sm" href="?id=${d.id}#verify">Open certificate</a></div>
          </form>
          </div>
        </div>`);
      wait.innerHTML = `<div class="cards">${cards.join("")}</div>`;
      wait.querySelectorAll(".card").forEach((card) => {
        $("form", card).onsubmit = async (ev) => {
          ev.preventDefault();
          const h = await fileFingerprint(ev.target.report);
          await send("Confirm authentic", (c) => c.authenticate(Number(card.dataset.id), h));
        };
      });
    }
    const ff = $("#flagf");
    if (ff) ff.onsubmit = async (ev) => {
      ev.preventDefault();
      const id = ev.target.id.value.trim(), reason = ev.target.reason.value.trim();
      if (!/^\d+$/.test(id)) return toast("Please enter a certificate number.", "error");
      if (!(await confirmDialog(`Report certificate ${id}?`, "Buyers will see your reason, and the artwork can no longer be sold.", "Report artwork", true))) return;
      await send("Report artwork", (c) => c.flag(Number(id), reason));
    };
  }

  // ---------- Community ----------
  async function renderCommunity() {
    const [count, total, members] = await Promise.all([reader.proposalCount(), reader.totalVotingPower(), reader.getMembers()]);
    const props = await Promise.all(Array.from({ length: Number(count) }, (_, i) => reader.getProposal(i).then((p) => ({ pid: i, p }))));
    const now = Math.floor(Date.now() / 1000);
    const needed = total / 2n + 1n;

    // Current experts and artists = result of executed proposals, checked against the contract
    const people = new Map();
    for (const { p } of props) if (p.executed && (Number(p.action) === 0 || Number(p.action) === 2)) people.set(p.target.toLowerCase(), p.target);
    const experts = [], artists = [];
    for (const addr of people.values()) {
      const [ex, ar] = await Promise.all([reader.isExpert(addr), reader.isArtist(addr)]);
      if (ex) experts.push(addr);
      if (ar) artists.push(addr);
    }

    const r = state.roles;
    view.innerHTML = `
      <h1>Community</h1>
      <p class="lead">ArtProof has no central gatekeeper. Holders of community voting tokens decide together which experts and artists may confirm artworks. A decision is carried out automatically as soon as more than half of all votes say yes.</p>
      <div class="grid2">
        <div><h2 style="margin-top:0">Approved experts</h2>${await peopleTable(experts)}</div>
        <div><h2 style="margin-top:0">Verified artists</h2>${await peopleTable(artists)}</div>
      </div>
      <h2>Votes</h2>
      <div id="props"></div>
      ${r.member ? `
      <h2>Make a proposal</h2>
      <form class="panel tint" id="pf" style="max-width:620px">
        <label for="p-action">What do you want to do?</label>
        <select id="p-action" name="action">${ACTIONS.map((t, i) => `<option value="${i}">${t}</option>`).join("")}</select>
        <label for="p-target">Their wallet address</label><input type="text" id="p-target" name="target" placeholder="0x…" autocomplete="off" required>
        <div id="namerow"><label for="p-name">Name shown to users</label><input type="text" id="p-name" name="name" placeholder="e.g. Dr. Anna Weber, Art Appraiser" autocomplete="off"></div>
        <p class="hint">Your own vote counts as yes automatically.</p>
        <div style="margin-top:12px"><button class="btn accent">Submit proposal</button></div>
      </form>` : `<p class="muted small" style="margin-top:28px">${state.account ? "Your wallet holds no voting tokens, so you can follow the votes but not take part." : "Community members: connect your wallet to vote."}</p>`}
      <h2>Members</h2>
      <p class="muted">${members.length} members hold ${total} voting tokens. A proposal needs ${needed} yes votes.</p>
      ${r.admin ? `<div id="admin"></div>` : ""}`;

    // proposals
    const box = $("#props");
    if (!props.length) box.innerHTML = `<div class="empty">No votes yet.</div>`;
    else {
      const rows = [];
      for (const { pid, p } of [...props].reverse()) {
        const open = !p.executed && Number(p.deadline) > now;
        const voted = state.account ? await reader.hasVoted(pid, state.account) : false;
        const pct = Math.min(100, Number((p.yes * 100n) / needed));
        let statusTxt = p.executed ? "<b>Carried out</b>" : open ? `<span class="progress"><i style="width:${pct}%"></i></span>${p.yes} of ${needed} yes` : "Closed without a majority";
        let act = "";
        if (open && r.member && !voted) act = `<button class="btn accent sm" data-vote="${pid}" data-s="1">Vote yes</button> <button class="btn ghost sm" data-vote="${pid}" data-s="0">Vote no</button>`;
        else if (open && voted) act = `<span class="muted small">You voted</span>`;
        rows.push(`<tr><td><b>${ACTIONS[Number(p.action)]}</b><br><span class="small">${p.name ? esc(p.name) + "<br>" : ""}<span class="muted" title="${esc(p.target)}">${short(p.target)}</span></span></td><td class="small">Proposed by ${await nameOf(p.proposer, "Member")}<br>${open ? "open until " + date(p.deadline) : ""}</td><td class="small">${statusTxt}</td><td style="text-align:right;white-space:nowrap">${act}</td></tr>`);
      }
      box.innerHTML = `<table class="list"><tr class="head"><th>Proposal</th><th>Details</th><th>Status</th><th></th></tr>${rows.join("")}</table>`;
      box.querySelectorAll("[data-vote]").forEach((b) => (b.onclick = () => send(b.dataset.s === "1" ? "Vote yes" : "Vote no", (c) => c.vote(Number(b.dataset.vote), b.dataset.s === "1"))));
    }

    const pf = $("#pf");
    if (pf) {
      const sel = pf.action, nr = $("#namerow");
      const sync = () => (nr.style.display = sel.value === "0" || sel.value === "2" ? "" : "none");
      sel.onchange = sync; sync();
      pf.onsubmit = async (ev) => {
        ev.preventDefault();
        const action = Number(sel.value), target = pf.target.value.trim(), name = pf.name.value.trim();
        if (!ethers.isAddress(target)) return toast("That doesn't look like a wallet address. It should start with 0x and have 42 characters.", "error");
        if ((action === 0 || action === 2) && !name) return toast("Please enter the name users will see.", "error");
        await send("Submit proposal", (c) => c.propose(action, target, name));
      };
    }

    if (r.admin) {
      const t = await reader.treasury();
      $("#admin").innerHTML = `
        <div class="panel" style="margin-top:20px;max-width:620px">
          <h3>Admin</h3>
          <p class="small">Collected platform fees: <b>${eth(t)}</b></p>
          ${t === 0n ? '<p class="small muted">Nothing to withdraw yet. Fees appear here after registrations and sales.</p>' : '<button class="btn sm" id="wd">Withdraw fees</button>'}
          <form id="am" style="margin-top:18px">
            <label for="am-addr">Give a voting token to a new member</label>
            <div class="row"><input type="text" id="am-addr" name="addr" placeholder="0x…" autocomplete="off" required><button class="btn ghost sm">Add member</button></div>
          </form>
        </div>`;
      if ($("#wd")) $("#wd").onclick = () => send("Withdraw fees", (c) => c.withdraw());
      $("#am").onsubmit = (ev) => {
        ev.preventDefault();
        const a = ev.target.addr.value.trim();
        if (!ethers.isAddress(a)) return toast("That doesn't look like a wallet address.", "error");
        send("Add member", (c) => c.addMember(a, 1));
      };
    }
  }

  async function peopleTable(list) {
    if (!list.length) return `<div class="empty">None yet.</div>`;
    const rows = [];
    for (const a of list) rows.push(`<tr><td><b>${await nameOf(a, "")}</b></td><td class="small muted" title="${esc(a)}">${short(a)}</td></tr>`);
    return `<table class="list people">${rows.join("")}</table>`;
  }

  // ------------------------------------------------------------------
  // Start
  // ------------------------------------------------------------------
  (async () => {
    // Reconnect silently if the user connected before
    if (window.ethereum) {
      try {
        const accs = await window.ethereum.request({ method: "eth_accounts" });
        if (accs && accs.length) await connect();
      } catch { /* ignore */ }
    }
    render();
  })();
})();
