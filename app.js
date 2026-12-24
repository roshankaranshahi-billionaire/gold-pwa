/* =========================================================
   GOLD COUNTER - Modular Vanilla JS + IndexedDB Engine
   ========================================================= */

const DB_NAME = "GoldCounterDB";
const DB_VERSION = 1;

const PURITIES = {
  GOLD: [
    { key: "G24", label: "24K / 999" },
    { key: "G22", label: "22K / 916" },
    { key: "G20", label: "20K / 833" },
    { key: "G18", label: "18K / 750" },
    { key: "G14", label: "14K / 585" }
  ],
  SILVER: [
    { key: "S999", label: "999 Silver" },
    { key: "S925", label: "925 Silver" },
    { key: "S900", label: "900 Silver" }
  ]
};

const DEFAULT_SETTINGS = {
  shopName: "Gold Counter",
  phone: "",
  gstin: "",
  address: "",
  defaultMaking: 12,
  rates: {
    G24: 0, G22: 0, G20: 0, G18: 0, G14: 0,
    S999: 0, S925: 0, S900: 0
  },
  rateUpdatedAt: null
};

// Decimal-safe integer arithmetic helpers (work in paise / milligrams)
const toPaise = (rupees) => Math.round((Number(rupees) || 0) * 100);
const fromPaise = (paise) => Math.round(paise) / 100;
const fmtINR = (val) => "₹" + Math.round(Number(val) || 0).toLocaleString("en-IN");
const fmtWt = (val) => (Number(val) || 0).toFixed(3) + " g";
const todayStr = () => new Date().toISOString().slice(0, 10);

const app = {
  db: null,
  settings: { ...DEFAULT_SETTINGS },
  billItems: [],
  stock: [], // Optional starter empty stock list (can be expanded)
  currentInvoiceModalData: null,

  async init() {
    this.loadSettings();
    this.db = await this.openDB();
    this.bindEvents();
    this.updateNetworkStatus();
    this.setDefaultDates();
    this.populatePuritySelects();
    this.applySettingsUI();
    await this.refreshAll();
  },

  openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains("invoices")) db.createObjectStore("invoices", { keyPath: "id" });
        if (!db.objectStoreNames.contains("oldGold")) db.createObjectStore("oldGold", { keyPath: "id" });
        if (!db.objectStoreNames.contains("customers")) db.createObjectStore("customers", { keyPath: "id" });
        if (!db.objectStoreNames.contains("orders")) db.createObjectStore("orders", { keyPath: "id" });
        if (!db.objectStoreNames.contains("pawns")) db.createObjectStore("pawns", { keyPath: "id" });
      };
      req.onsuccess = (e) => resolve(e.target.result);
      req.onerror = (e) => reject(e.target.error);
    });
  },

  idbGetAll(store) {
    return new Promise((resolve) => {
      const tx = this.db.transaction(store, "readonly");
      const req = tx.objectStore(store).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });
  },

  idbPut(store, item) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, "readwrite");
      const req = tx.objectStore(store).put(item);
      req.onsuccess = () => resolve(item);
      req.onerror = (e) => reject(e.target.error);
    });
  },

  loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem("gc_settings"));
      if (saved) this.settings = { ...DEFAULT_SETTINGS, ...saved, rates: { ...DEFAULT_SETTINGS.rates, ...(saved.rates || {}) } };
    } catch (_) {}
  },

  persistSettings() {
    localStorage.setItem("gc_settings", JSON.stringify(this.settings));
  },

  bindEvents() {
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => this.switchTab(btn.dataset.tab));
    });

    window.addEventListener("online", () => this.updateNetworkStatus());
    window.addEventListener("offline", () => this.updateNetworkStatus());

    ["itemGross", "itemStone", "itemRate", "itemMakingType", "itemMakingVal"].forEach((id) => {
      document.getElementById(id).addEventListener("input", () => this.updateItemPreview());
    });

    ["billTaxMode", "billExchangeCredit", "payCash", "payUpi", "payBank", "payCard"].forEach((id) => {
      document.getElementById(id).addEventListener("input", () => this.recalcBillSummary());
    });

    ["ogGross", "ogStone", "ogMeltPct", "ogRate"].forEach((id) => {
      document.getElementById(id).addEventListener("input", () => this.recalcOldGold());
    });

    document.getElementById("billCustName").addEventListener("change", (e) => this.autofillCustomer(e.target.value));
  },

  switchTab(tabId) {
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    document.getElementById(`tab-${tabId}`).classList.add("active");

    document.querySelectorAll(".nav-btn, .bnav-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tabId);
    });

    const titles = {
      dashboard: "Dashboard", "new-bill": "New Bill", sales: "Sales & Invoices",
      "old-gold": "Old Gold / Exchange", customers: "Customer Ledger",
      pawn: "Pawn / Pledge", reports: "Reports", settings: "Settings & Rates"
    };
    document.getElementById("topbarTitle").textContent = titles[tabId] || "Gold Counter";
    if (tabId === "reports") this.renderReports();
  },

  updateNetworkStatus() {
    const online = navigator.onLine;
    const text = online ? "● Online" : "● Offline";
    ["netStatusBadge", "sidebarStatus"].forEach((id) => {
      const el = document.getElementById(id);
      el.textContent = text;
      el.className = `status-pill ${online ? "online" : "offline"}`;
    });
  },

  setDefaultDates() {
    const d = todayStr();
    document.getElementById("topbarDate").textContent = new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
    document.getElementById("billDate").value = d;
    document.getElementById("pawnDate").value = d;
    const due = new Date();
    due.setMonth(due.getMonth() + 6);
    document.getElementById("pawnDueDate").value = due.toISOString().slice(0, 10);
  },

  toast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.add("hidden"), 2600);
  },

  // ---------- SETTINGS & RATES ----------
  applySettingsUI() {
    document.getElementById("sidebarShopName").textContent = this.settings.shopName;
    document.getElementById("topbarShopName").textContent = this.settings.shopName;
    document.getElementById("setShopName").value = this.settings.shopName;
    document.getElementById("setShopPhone").value = this.settings.phone;
    document.getElementById("setShopGstin").value = this.settings.gstin;
    document.getElementById("setShopAddress").value = this.settings.address;
    document.getElementById("setDefaultMaking").value = this.settings.defaultMaking;
    document.getElementById("itemMakingVal").value = this.settings.defaultMaking;

    Object.keys(this.settings.rates).forEach((k) => {
      const el = document.getElementById(`rate${k}`);
      if (el) el.value = this.settings.rates[k] || "";
    });
    document.getElementById("rateLastUpdated").textContent = this.settings.rateUpdatedAt || "Never";
    this.renderRateStrip();
  },

  renderRateStrip() {
    const r = this.settings.rates;
    const chips = [
      ["24K Gold", r.G24], ["22K Gold", r.G22], ["18K Gold", r.G18],
      ["999 Silver", r.S999], ["925 Silver", r.S925]
    ];
    document.getElementById("dashboardRateStrip").innerHTML = chips.map(([lbl, val]) => `
      <div class="rate-chip"><small>${lbl} / g</small><strong>${val > 0 ? fmtINR(val) : "Not set"}</strong></div>
    `).join("");
  },

  saveRates() {
    Object.keys(this.settings.rates).forEach((k) => {
      const el = document.getElementById(`rate${k}`);
      if (el) this.settings.rates[k] = Number(el.value) || 0;
    });
    this.settings.rateUpdatedAt = new Date().toLocaleString("en-IN");
    this.persistSettings();
    this.applySettingsUI();
    this.onItemPurityChange();
    this.toast("Daily rates saved!");
  },

  saveSettings() {
    this.settings.shopName = document.getElementById("setShopName").value.trim() || "Gold Counter";
    this.settings.phone = document.getElementById("setShopPhone").value.trim();
    this.settings.gstin = document.getElementById("setShopGstin").value.trim().toUpperCase();
    this.settings.address = document.getElementById("setShopAddress").value.trim();
    this.settings.defaultMaking = Number(document.getElementById("setDefaultMaking").value) || 12;
    this.persistSettings();
    this.applySettingsUI();
    this.toast("Shop settings saved!");
  },

  // ---------- NEW BILL ----------
  populatePuritySelects() {
    this.onItemMetalChange();
    this.onOgMetalChange();
    const stockSel = document.getElementById("billStockSelect");
    stockSel.innerHTML = `<option value="">-- Direct entry (no stock added) --</option>`;
  },

  setBillMethod(method) {
    document.getElementById("modeDirectBtn").classList.toggle("active", method === "direct");
    document.getElementById("modeStockBtn").classList.toggle("active", method === "stock");
    document.getElementById("stockPickerRow").classList.toggle("hidden", method !== "stock");
  },

  onItemMetalChange() {
    const metal = document.getElementById("itemMetal").value;
    const sel = document.getElementById("itemPurity");
    sel.innerHTML = PURITIES[metal].map((p) => `<option value="${p.key}">${p.label}</option>`).join("");
    if (metal === "GOLD") sel.value = "G22";
    this.onItemPurityChange();
  },

  onItemPurityChange() {
    const key = document.getElementById("itemPurity").value;
    document.getElementById("itemRate").value = this.settings.rates[key] || 0;
    this.updateItemPreview();
  },

  calcMakingPaise(metalPaise, netWt, type, val) {
    if (type === "PERCENT") return Math.round((metalPaise * val) / 100);
    if (type === "PER_GRAM") return Math.round(toPaise(val) * netWt);
    return toPaise(val);
  },

  updateItemPreview() {
    const gross = Math.max(0, Number(document.getElementById("itemGross").value) || 0);
    const stone = Math.max(0, Number(document.getElementById("itemStone").value) || 0);
    const net = Math.max(0, gross - stone);
    document.getElementById("itemNet").value = net.toFixed(3);

    const ratePaise = toPaise(document.getElementById("itemRate").value);
    const metalPaise = Math.round(net * ratePaise);
    const mType = document.getElementById("itemMakingType").value;
    const mVal = Number(document.getElementById("itemMakingVal").value) || 0;
    const makingPaise = this.calcMakingPaise(metalPaise, net, mType, mVal);

    document.getElementById("itemPreviewTotal").value = fmtINR(fromPaise(metalPaise + makingPaise));
  },

  addBillItem() {
    const desc = document.getElementById("itemDesc").value.trim();
    const metal = document.getElementById("itemMetal").value;
    const purityKey = document.getElementById("itemPurity").value;
    const purityLabel = PURITIES[metal].find((p) => p.key === purityKey)?.label || purityKey;
    const gross = Number(document.getElementById("itemGross").value) || 0;
    const stone = Number(document.getElementById("itemStone").value) || 0;
    const net = Math.max(0, gross - stone);
    const rate = Number(document.getElementById("itemRate").value) || 0;
    const mType = document.getElementById("itemMakingType").value;
    const mVal = Number(document.getElementById("itemMakingVal").value) || 0;

    if (!desc) return this.toast("Enter jewellery description");
    if (net <= 0) return this.toast("Net weight must be greater than 0");
    if (rate <= 0) return this.toast("Enter valid rate per gram");

    const metalPaise = Math.round(net * toPaise(rate));
    const makingPaise = this.calcMakingPaise(metalPaise, net, mType, mVal);
    const taxablePaise = metalPaise + makingPaise;

    this.billItems.push({
      desc, metal, purityKey, purityLabel, gross, stone, net, rate,
      makingType: mType, makingVal: mVal,
      metalVal: fromPaise(metalPaise),
      makingCharges: fromPaise(makingPaise),
      taxableVal: fromPaise(taxablePaise)
    });

    document.getElementById("itemDesc").value = "";
    document.getElementById("itemGross").value = "";
    document.getElementById("itemStone").value = "0";
    this.updateItemPreview();
    this.renderBillItems();
    this.recalcBillSummary();
  },

  removeBillItem(idx) {
    this.billItems.splice(idx, 1);
    this.renderBillItems();
    this.recalcBillSummary();
  },

  renderBillItems() {
    const body = document.getElementById("billItemsBody");
    if (!this.billItems.length) {
      body.innerHTML = `<tr><td colspan="8" class="empty">No items added yet.</td></tr>`;
      return;
    }
    body.innerHTML = this.billItems.map((it, i) => `
      <tr>
        <td>${it.desc}</td>
        <td>${it.metal} ${it.purityLabel}</td>
        <td>${it.gross.toFixed(3)} / <strong>${it.net.toFixed(3)} g</strong></td>
        <td>${fmtINR(it.rate)}</td>
        <td>${fmtINR(it.metalVal)}</td>
        <td>${fmtINR(it.makingCharges)}</td>
        <td><strong>${fmtINR(it.taxableVal)}</strong></td>
        <td><button class="btn ghost sm" onclick="app.removeBillItem(${i})">✕</button></td>
      </tr>
    `).join("");
  },

  calculateBillTotals() {
    const metalPaise = this.billItems.reduce((s, i) => s + toPaise(i.metalVal), 0);
    const makingPaise = this.billItems.reduce((s, i) => s + toPaise(i.makingCharges), 0);
    const taxablePaise = metalPaise + makingPaise;
    const taxMode = document.getElementById("billTaxMode").value;

    let cgstPaise = 0, sgstPaise = 0, igstPaise = 0;
    if (taxMode === "GST_INTRA") {
      cgstPaise = Math.round(taxablePaise * 0.015);
      sgstPaise = Math.round(taxablePaise * 0.015);
    } else if (taxMode === "GST_INTER") {
      igstPaise = Math.round(taxablePaise * 0.03);
    }

    const totalPaise = taxablePaise + cgstPaise + sgstPaise + igstPaise;
    const total = Math.round(fromPaise(totalPaise));
    const exchange = Math.round(Number(document.getElementById("billExchangeCredit").value) || 0);
    const netPayable = Math.max(0, total - exchange);

    const cash = Number(document.getElementById("payCash").value) || 0;
    const upi = Number(document.getElementById("payUpi").value) || 0;
    const bank = Number(document.getElementById("payBank").value) || 0;
    const card = Number(document.getElementById("payCard").value) || 0;
    const paid = cash + upi + bank + card;
    const balance = Math.max(0, netPayable - paid);

    return {
      metal: fromPaise(metalPaise), making: fromPaise(makingPaise), taxable: fromPaise(taxablePaise),
      cgst: fromPaise(cgstPaise), sgst: fromPaise(sgstPaise), igst: fromPaise(igstPaise),
      total, exchange, netPayable, cash, upi, bank, card, paid, balance, taxMode
    };
  },

  recalcBillSummary() {
    const t = this.calculateBillTotals();
    document.getElementById("sumMetal").textContent = fmtINR(t.metal);
    document.getElementById("sumMaking").textContent = fmtINR(t.making);
    document.getElementById("sumTaxable").textContent = fmtINR(t.taxable);
    document.getElementById("sumCgst").textContent = fmtINR(t.cgst);
    document.getElementById("sumSgst").textContent = fmtINR(t.sgst);
    document.getElementById("sumIgst").textContent = fmtINR(t.igst);
    document.getElementById("rowCgst").classList.toggle("hidden", t.taxMode !== "GST_INTRA");
    document.getElementById("rowSgst").classList.toggle("hidden", t.taxMode !== "GST_INTRA");
    document.getElementById("rowIgst").classList.toggle("hidden", t.taxMode !== "GST_INTER");
    document.getElementById("sumTotal").textContent = fmtINR(t.total);
    document.getElementById("sumExchange").textContent = "- " + fmtINR(t.exchange);
    document.getElementById("sumNetPayable").textContent = fmtINR(t.netPayable);
    document.getElementById("sumPaid").textContent = fmtINR(t.paid);
    document.getElementById("sumBalance").textContent = fmtINR(t.balance);
  },

  fillFullPayment(mode) {
    ["payCash", "payUpi", "payBank", "payCard"].forEach((id) => (document.getElementById(id).value = 0));
    const t = this.calculateBillTotals();
    if (mode === "cash") document.getElementById("payCash").value = t.netPayable;
    if (mode === "upi") document.getElementById("payUpi").value = t.netPayable;
    this.recalcBillSummary();
  },

  async saveInvoice() {
    const custName = document.getElementById("billCustName").value.trim();
    const custMobile = document.getElementById("billCustMobile").value.trim();
    if (!custName) return this.toast("Enter customer name");
    if (!this.billItems.length) return this.toast("Add at least one item");

    const totals = this.calculateBillTotals();
    const invoices = await this.idbGetAll("invoices");
    const invNo = `INV-${String(invoices.length + 1).padStart(4, "0")}`;

    const invoice = {
      id: invNo,
      date: document.getElementById("billDate").value || todayStr(),
      createdAt: new Date().toISOString(),
      customer: {
        name: custName,
        mobile: custMobile,
        address: document.getElementById("billCustAddress").value.trim(),
        gstin: document.getElementById("billCustGstin").value.trim().toUpperCase()
      },
      items: JSON.parse(JSON.stringify(this.billItems)),
      totals,
      status: totals.balance <= 0 ? "PAID" : totals.paid > 0 ? "PARTIAL" : "DUE"
    };

    await this.idbPut("invoices", invoice);
    await this.upsertCustomer(invoice.customer);

    this.billItems = [];
    ["billCustName", "billCustMobile", "billCustAddress", "billCustGstin"].forEach((id) => (document.getElementById(id).value = ""));
    ["billExchangeCredit", "payCash", "payUpi", "payBank", "payCard"].forEach((id) => (document.getElementById(id).value = 0));
    this.renderBillItems();
    this.recalcBillSummary();
    await this.refreshAll();
    this.showInvoiceModal(invoice);
    this.toast(`Invoice ${invNo} saved!`);
  },

  async upsertCustomer(cust) {
    if (!cust.name) return;
    const id = cust.mobile || `C-${Date.now()}`;
    await this.idbPut("customers", { id, ...cust });
  },

  async autofillCustomer(name) {
    const custs = await this.idbGetAll("customers");
    const match = custs.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (match) {
      document.getElementById("billCustMobile").value = match.mobile || "";
      document.getElementById("billCustAddress").value = match.address || "";
    }
  },

  showInvoiceModal(inv) {
    this.currentInvoiceModalData = inv;
    const html = `
      <div class="inv-head">
        <div>
          <h2 style="color:#94722E;">${this.settings.shopName}</h2>
          <div class="tiny">${this.settings.address || ""} ${this.settings.phone ? "• " + this.settings.phone : ""}</div>
          ${this.settings.gstin ? `<div class="tiny">GSTIN: ${this.settings.gstin}</div>` : ""}
        </div>
        <div style="text-align:right;">
          <strong>${inv.id}</strong>
          <div class="tiny">Date: ${inv.date}</div>
        </div>
      </div>
      <div style="margin-bottom:10px;">
        <strong>Customer:</strong> ${inv.customer.name} ${inv.customer.mobile ? `(${inv.customer.mobile})` : ""}
        ${inv.customer.gstin ? `<div class="tiny">Customer GSTIN: ${inv.customer.gstin}</div>` : ""}
      </div>
      <table>
        <thead>
          <tr><th>Item</th><th>Purity</th><th>Net Wt</th><th>Rate/g</th><th>Metal</th><th>Making</th><th>Taxable</th></tr>
        </thead>
        <tbody>
          ${inv.items.map((it) => `
            <tr>
              <td>${it.desc}</td><td>${it.purityLabel}</td><td>${it.net.toFixed(3)} g</td>
              <td>${fmtINR(it.rate)}</td><td>${fmtINR(it.metalVal)}</td><td>${fmtINR(it.makingCharges)}</td><td>${fmtINR(it.taxableVal)}</td>
            </tr>`).join("")}
        </tbody>
      </table>
      <div style="margin-top:12px; text-align:right; line-height:1.7;">
        <div>Taxable Value: <strong>${fmtINR(inv.totals.taxable)}</strong></div>
        ${inv.totals.taxMode === "GST_INTRA" ? `<div>CGST (1.5%): ${fmtINR(inv.totals.cgst)} | SGST (1.5%): ${fmtINR(inv.totals.sgst)}</div>` : ""}
        ${inv.totals.taxMode === "GST_INTER" ? `<div>IGST (3%): ${fmtINR(inv.totals.igst)}</div>` : ""}
        <div style="font-size:16px;"><strong>Grand Total: ${fmtINR(inv.totals.total)}</strong></div>
        ${inv.totals.exchange > 0 ? `<div>Old Gold Exchange: - ${fmtINR(inv.totals.exchange)}</div>` : ""}
        <div>Paid: ${fmtINR(inv.totals.paid)} | <strong>Balance: ${fmtINR(inv.totals.balance)}</strong></div>
      </div>
    `;
    document.getElementById("invoicePrintArea").innerHTML = html;
    document.getElementById("whatsappShareBtn").onclick = () => {
      const msg = `${this.settings.shopName}\nInvoice: ${inv.id}\nDate: ${inv.date}\nCustomer: ${inv.customer.name}\nTotal: ${fmtINR(inv.totals.total)}\nPaid: ${fmtINR(inv.totals.paid)}\nBalance: ${fmtINR(inv.totals.balance)}`;
      window.open(`https://wa.me/91${inv.customer.mobile || ""}?text=${encodeURIComponent(msg)}`, "_blank");
    };
    document.getElementById("invoiceModal").classList.remove("hidden");
  },

  closeModal() {
    document.getElementById("invoiceModal").classList.add("hidden");
  },

  // ---------- OLD GOLD ----------
  onOgMetalChange() {
    const metal = document.getElementById("ogMetal").value;
    const sel = document.getElementById("ogPurity");
    sel.innerHTML = PURITIES[metal].map((p) => `<option value="${p.key}">${p.label}</option>`).join("");
    const key = sel.value;
    document.getElementById("ogRate").value = this.settings.rates[key] || 0;
    this.recalcOldGold();
  },

  recalcOldGold() {
    const gross = Number(document.getElementById("ogGross").value) || 0;
    const stone = Number(document.getElementById("ogStone").value) || 0;
    const meltPct = Number(document.getElementById("ogMeltPct").value) || 0;
    const rate = Number(document.getElementById("ogRate").value) || 0;
    const afterStone = Math.max(0, gross - stone);
    const finalNet = afterStone * (1 - meltPct / 100);
    const val = Math.round(finalNet * rate);

    document.getElementById("ogFinalNet").value = finalNet.toFixed(3);
    document.getElementById("ogFinalVal").value = fmtINR(val);
    return { finalNet, val };
  },

  async saveOldGold() {
    const name = document.getElementById("ogCustName").value.trim();
    const { finalNet, val } = this.recalcOldGold();
    if (!name || val <= 0) return this.toast("Enter customer name and valid weight/rate");

    const all = await this.idbGetAll("oldGold");
    const rec = {
      id: `OG-${String(all.length + 1).padStart(4, "0")}`,
      date: todayStr(),
      type: document.getElementById("ogType").value,
      customerName: name,
      mobile: document.getElementById("ogCustMobile").value.trim(),
      metal: document.getElementById("ogMetal").value,
      purity: document.getElementById("ogPurity").value,
      finalNet,
      value: val
    };
    await this.idbPut("oldGold", rec);
    this.toast(`Saved ${rec.id} (${fmtINR(val)})`);
    this.renderOldGold();
  },

  useOldGoldInBill() {
    const { val } = this.recalcOldGold();
    document.getElementById("billExchangeCredit").value = val;
    this.recalcBillSummary();
    this.switchTab("new-bill");
    this.toast(`Applied ${fmtINR(val)} exchange credit to New Bill`);
  },

  // ---------- ORDERS & PAWN ----------
  async saveOrder() {
    const name = document.getElementById("ordCustName").value.trim();
    const desc = document.getElementById("ordDesc").value.trim();
    if (!name || !desc) return this.toast("Enter customer and order details");
    await this.idbPut("orders", {
      id: `ORD-${Date.now()}`, date: todayStr(), name,
      mobile: document.getElementById("ordCustMobile").value.trim(),
      desc, advance: Number(document.getElementById("ordAdvance").value) || 0, status: "PENDING"
    });
    document.getElementById("ordDesc").value = "";
    this.refreshAll();
    this.toast("Order saved");
  },

  async savePawn() {
    const name = document.getElementById("pawnCustName").value.trim();
    const principal = Number(document.getElementById("pawnPrincipal").value) || 0;
    if (!name || principal <= 0) return this.toast("Enter customer name and principal");
    const all = await this.idbGetAll("pawns");
    const rec = {
      id: `PWN-${String(all.length + 1).padStart(4, "0")}`,
      date: document.getElementById("pawnDate").value || todayStr(),
      dueDate: document.getElementById("pawnDueDate").value,
      name, mobile: document.getElementById("pawnCustMobile").value.trim(),
      article: document.getElementById("pawnArticle").value.trim(),
      netWt: Number(document.getElementById("pawnNet").value) || 0,
      principal, paid: 0,
      rate: Number(document.getElementById("pawnRate").value) || 1.5,
      method: document.getElementById("pawnMethod").value,
      status: "ACTIVE"
    };
    await this.idbPut("pawns", rec);
    this.refreshAll();
    this.toast(`Pawn loan ${rec.id} saved`);
  },

  // ---------- RENDERING ----------
  async refreshAll() {
    await this.renderDashboard();
    await this.renderSales();
    await this.renderOldGold();
    await this.renderCustomers();
    await this.renderPawns();
  },

  async renderDashboard() {
    const invoices = await this.idbGetAll("invoices");
    const pawns = await this.idbGetAll("pawns");
    const orders = await this.idbGetAll("orders");
    const today = todayStr();

    let todaySales = 0, goldG = 0, silverG = 0, cashToday = 0, onlineToday = 0, outstanding = 0;
    invoices.forEach((inv) => {
      outstanding += inv.totals.balance || 0;
      if (inv.date === today) {
        todaySales += inv.totals.total || 0;
        cashToday += inv.totals.cash || 0;
        onlineToday += (inv.totals.upi || 0) + (inv.totals.bank || 0) + (inv.totals.card || 0);
        inv.items.forEach((it) => {
          if (it.metal === "GOLD") goldG += it.net;
          else silverG += it.net;
        });
      }
    });

    document.getElementById("kpiTodaySales").textContent = fmtINR(todaySales);
    document.getElementById("kpiGoldSold").textContent = fmtWt(goldG);
    document.getElementById("kpiSilverSold").textContent = fmtWt(silverG);
    document.getElementById("kpiCashToday").textContent = fmtINR(cashToday);
    document.getElementById("kpiOnlineToday").textContent = fmtINR(onlineToday);
    document.getElementById("kpiOutstanding").textContent = fmtINR(outstanding);
    document.getElementById("kpiActivePawns").textContent = pawns.filter((p) => p.status === "ACTIVE").length;
    document.getElementById("kpiPendingOrders").textContent = orders.filter((o) => o.status === "PENDING").length;

    const recent = [...invoices].reverse().slice(0, 6);
    const body = document.getElementById("dashRecentTxns");
    body.innerHTML = recent.length
      ? recent.map((inv) => `
        <tr>
          <td><strong>${inv.id}</strong></td><td>${inv.date}</td><td>${inv.customer.name}</td>
          <td>${fmtINR(inv.totals.total)}</td><td>${fmtINR(inv.totals.paid)}</td>
          <td>${fmtINR(inv.totals.balance)}</td>
          <td><span class="badge ${inv.status.toLowerCase()}">${inv.status}</span></td>
        </tr>`).join("")
      : `<tr><td colspan="7" class="empty">No transactions yet. Create your first bill!</td></tr>`;
  },

  async renderSales() {
    const invoices = (await this.idbGetAll("invoices")).reverse();
    const q = (document.getElementById("salesSearch")?.value || "").toLowerCase();
    const filtered = invoices.filter((inv) => !q || inv.id.toLowerCase().includes(q) || inv.customer.name.toLowerCase().includes(q) || (inv.customer.mobile || "").includes(q));
    const body = document.getElementById("salesTableBody");
    body.innerHTML = filtered.length
      ? filtered.map((inv) => `
        <tr>
          <td><strong>${inv.id}</strong></td><td>${inv.date}</td><td>${inv.customer.name}</td>
          <td>${inv.items.length}</td><td>${fmtINR(inv.totals.total)}</td>
          <td>${fmtINR(inv.totals.paid)}</td><td>${fmtINR(inv.totals.balance)}</td>
          <td><span class="badge ${inv.status.toLowerCase()}">${inv.status}</span></td>
          <td><button class="btn secondary sm" onclick='app.openInvoiceById("${inv.id}")'>View</button></td>
        </tr>`).join("")
      : `<tr><td colspan="9" class="empty">No invoices found.</td></tr>`;
  },

  async openInvoiceById(id) {
    const inv = (await this.idbGetAll("invoices")).find((i) => i.id === id);
    if (inv) this.showInvoiceModal(inv);
  },

  async renderOldGold() {
    const list = (await this.idbGetAll("oldGold")).reverse();
    document.getElementById("ogTableBody").innerHTML = list.length
      ? list.map((r) => `
        <tr>
          <td><strong>${r.id}</strong></td><td>${r.date}</td><td>${r.type}</td>
          <td>${r.customerName}</td><td>${r.metal} ${r.purity}</td>
          <td>${r.finalNet.toFixed(3)} g</td><td><strong>${fmtINR(r.value)}</strong></td>
        </tr>`).join("")
      : `<tr><td colspan="7" class="empty">No old gold records yet.</td></tr>`;
  },

  async renderCustomers() {
    const custs = await this.idbGetAll("customers");
    const invoices = await this.idbGetAll("invoices");
    document.getElementById("customerDatalist").innerHTML = custs.map((c) => `<option value="${c.name}">`).join("");

    const body = document.getElementById("custTableBody");
    body.innerHTML = custs.length
      ? custs.map((c) => {
          const mine = invoices.filter((i) => i.customer.mobile === c.mobile && i.customer.name === c.name);
          const billed = mine.reduce((s, i) => s + i.totals.total, 0);
          const paid = mine.reduce((s, i) => s + i.totals.paid, 0);
          const bal = mine.reduce((s, i) => s + i.totals.balance, 0);
          return `<tr><td>${c.id}</td><td><strong>${c.name}</strong></td><td>${c.mobile || "-"}</td><td>${fmtINR(billed)}</td><td>${fmtINR(paid)}</td><td class="danger-text">${fmtINR(bal)}</td><td>-</td></tr>`;
        }).join("")
      : `<tr><td colspan="7" class="empty">No customers recorded yet.</td></tr>`;

    const orders = await this.idbGetAll("orders");
    document.getElementById("ordersTableBody").innerHTML = orders.length
      ? orders.map((o) => `<tr><td>${o.date}</td><td>${o.name}</td><td>${o.desc}</td><td>${fmtINR(o.advance)}</td><td>${o.status}</td><td>-</td></tr>`).join("")
      : `<tr><td colspan="6" class="empty">No orders yet.</td></tr>`;
  },

  async renderPawns() {
    const pawns = (await this.idbGetAll("pawns")).reverse();
    document.getElementById("pawnTableBody").innerHTML = pawns.length
      ? pawns.map((p) => `
        <tr>
          <td><strong>${p.id}</strong></td><td>${p.date}</td><td>${p.name}</td>
          <td>${p.article} (${p.netWt} g)</td><td>${fmtINR(p.principal)}</td>
          <td>${fmtINR(p.paid)}</td><td><span class="badge">${p.status}</span></td><td>-</td>
        </tr>`).join("")
      : `<tr><td colspan="8" class="empty">No pawn loans recorded.</td></tr>`;
  },

  async renderReports() {
    const invoices = await this.idbGetAll("invoices");
    const totalSales = invoices.reduce((s, i) => s + i.totals.total, 0);
    const totalCash = invoices.reduce((s, i) => s + i.totals.cash, 0);
    const totalOnline = invoices.reduce((s, i) => s + i.totals.upi + i.totals.bank + i.totals.card, 0);
    const totalBal = invoices.reduce((s, i) => s + i.totals.balance, 0);

    document.getElementById("reportSummaryGrid").innerHTML = `
      <div class="card kpi"><div class="kpi-label">Total Sales</div><div class="kpi-val">${fmtINR(totalSales)}</div></div>
      <div class="card kpi"><div class="kpi-label">Cash Collected</div><div class="kpi-val">${fmtINR(totalCash)}</div></div>
      <div class="card kpi"><div class="kpi-label">Online Collected</div><div class="kpi-val">${fmtINR(totalOnline)}</div></div>
      <div class="card kpi"><div class="kpi-label">Outstanding Balance</div><div class="kpi-val danger-text">${fmtINR(totalBal)}</div></div>
    `;
  },

  // ---------- EXPORT & BACKUP ----------
  async exportSalesCSV() {
    const invoices = await this.idbGetAll("invoices");
    const rows = [["Invoice", "Date", "Customer", "Mobile", "Total", "Paid", "Balance", "Status"]];
    invoices.forEach((i) => rows.push([i.id, i.date, i.customer.name, i.customer.mobile, i.totals.total, i.totals.paid, i.totals.balance, i.status]));
    const csv = rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    this.downloadFile(csv, "gold-counter-sales.csv", "text/csv");
  },

  async exportJSONBackup() {
    const data = {
      exportedAt: new Date().toISOString(),
      settings: this.settings,
      invoices: await this.idbGetAll("invoices"),
      oldGold: await this.idbGetAll("oldGold"),
      customers: await this.idbGetAll("customers"),
      orders: await this.idbGetAll("orders"),
      pawns: await this.idbGetAll("pawns")
    };
    this.downloadFile(JSON.stringify(data, null, 2), `gold-counter-backup-${todayStr()}.json`, "application/json");
  },

  async importJSONBackup(event) {
    const file = event.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.settings) { this.settings = data.settings; this.persistSettings(); this.applySettingsUI(); }
      for (const store of ["invoices", "oldGold", "customers", "orders", "pawns"]) {
        if (Array.isArray(data[store])) {
          for (const item of data[store]) await this.idbPut(store, item);
        }
      }
      await this.refreshAll();
      this.toast("Backup restored successfully!");
    } catch (err) {
      this.toast("Invalid backup file");
    }
  },

  downloadFile(content, filename, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = filename;
    a.click();
  }
};

window.addEventListener("DOMContentLoaded", () => app.init());