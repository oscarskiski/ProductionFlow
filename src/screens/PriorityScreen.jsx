import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import {
  AlertTriangle, ArrowDown, ArrowUp, Calendar, Check, ChevronDown, Clock, Edit, ExternalLink,
  FileText, GripVertical, LayoutList, Package, Plus, RotateCcw, Search, Split, Trash2, Truck, X,
} from 'lucide-react'
import Sidebar from '../components/Sidebar'
import TopbarActions from '../components/TopbarActions'
import NewOrderForm from '../components/NewOrderForm'
import SplitOrderModal from '../components/SplitOrderModal'
import PartsMapModal from '../components/PartsMapModal'
import PriorityClassic from '../components/PriorityClassic'
import { useConfirm } from '../components/ConfirmDialog'
import { crReason, resetWeekRanks, saveOrderRanks } from '../lib/priority'
import { splitOrder } from '../lib/splitOrder'
import { deleteOrders } from '../lib/orders'
import { canEdit, getCurrentUser } from '../lib/auth'
import { useAppData } from '../store/AppDataContext'
import {
  applyColumnFilters, applyQuickFilters, applyTextFilters, TEXT_OPS, columnByKey, computeRankUpdates, dayName, deptText,
  distinctValues, filterKeyOf, formatDate, formatPrice, isLate, isShipped, isoWeekOf, matchesSearch, nextSort,
  sortPriority, sortRows, statusChips, todayISO, visibleColumns,
} from '../lib/orderGrid'

// Priority — every order in one Access-style grid. Excel-like ▾ filters on
// every column, click a header to sort, drag rows (in priority order) to set
// manual ranks, click a row for the detail panel with Edit / Split / Parts
// map / Delete. Reads only the AppDataContext cache; writes go through the
// lib functions and patch the cache (no full reload except after a split).
// The old week-list page lives on as components/PriorityClassic.

const VIEW_KEY = 'pf.priority.view'
const stateKey = (userId) => `pf.priorityGrid.v1:${userId || 'anon'}`
const EMPTY_QUICK = { thisWeek: false, late: false, noRouting: false, sendWeek: null }
const DEFAULT_STATE = { filters: {}, textFilters: {}, sort: null, search: '', quick: EMPTY_QUICK, showShipped: false }

function readJSON(key) {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null } catch { return null }
}
function writeJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* private mode etc. */ }
}
function loadGridState(userId) {
  const s = readJSON(stateKey(userId))
  if (!s || typeof s !== 'object') return DEFAULT_STATE
  return {
    filters: s.filters && typeof s.filters === 'object' ? s.filters : {},
    textFilters: s.textFilters && typeof s.textFilters === 'object' ? s.textFilters : {},
    sort: s.sort && columnByKey.has(s.sort.key) ? s.sort : null,
    search: typeof s.search === 'string' ? s.search : '',
    quick: { ...EMPTY_QUICK, ...(s.quick || {}) },
    showShipped: !!s.showShipped,
  }
}

const styles = `
:root {
  --bg: #f4f2ee; --bg-2: #ece8e0;
  --surface: #ffffff; --surface-2: #fbf9f5; --surface-3: #f1eee7;
  --ink: #1a1d24; --ink-2: #4a4e5a; --ink-3: #8a8e99;
  --hairline: rgba(26,29,36,0.08); --hairline-2: rgba(26,29,36,0.12);
  --navy: #1f2a44; --navy-2: #2a3656; --navy-soft: rgba(31,42,68,0.08);
  --amber: #e89a3c; --amber-2: #f0ae5c; --amber-soft: rgba(232,154,60,0.14);
  --red: #d2533a; --red-soft: rgba(210,83,58,0.10);
  --green: #4caf6a; --green-soft: rgba(76,175,106,0.12);
  --yellow: #d4a531; --yellow-soft: rgba(212,165,49,0.14);
  --shadow-card: 0 1px 0 rgba(255,255,255,0.6) inset, 0 1px 2px rgba(26,29,36,0.04), 0 8px 20px rgba(26,29,36,0.04);
  --shadow-pop: 0 1px 0 rgba(255,255,255,0.6) inset, 0 1px 2px rgba(26,29,36,0.06), 0 12px 28px rgba(26,29,36,0.10);
  --shadow-btn: 0 1px 0 rgba(255,255,255,0.18) inset, 0 6px 16px rgba(31,42,68,0.24), 0 2px 4px rgba(31,42,68,0.16);
  --r-sm: 12px; --r-md: 16px; --r-lg: 22px;
}
[data-theme="dark"] {
  --bg: #0e1118; --bg-2: #131722;
  --surface: #1a1f2c; --surface-2: #20263488; --surface-3: #232938;
  --ink: #f1f2f5; --ink-2: #b8bcc8; --ink-3: #7c8090;
  --hairline: rgba(255,255,255,0.07); --hairline-2: rgba(255,255,255,0.12);
  --navy: #2e3d63; --navy-2: #3a4b76; --navy-soft: rgba(88,114,180,0.18);
  --amber: #f0ae5c; --amber-2: #f5c178; --amber-soft: rgba(240,174,92,0.16);
  --shadow-card: 0 1px 0 rgba(255,255,255,0.04) inset, 0 8px 20px rgba(0,0,0,0.4);
  --shadow-pop: 0 1px 0 rgba(255,255,255,0.04) inset, 0 12px 28px rgba(0,0,0,0.45);
  --shadow-btn: 0 1px 0 rgba(255,255,255,0.12) inset, 0 6px 16px rgba(0,0,0,0.5);
}
* { box-sizing: border-box; }
html, body {
  margin:0; padding:0; min-height: 100vh;
  font-family: 'Inter', -apple-system, system-ui, sans-serif;
  color: var(--ink); letter-spacing: -0.01em;
  -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility;
  background: radial-gradient(120% 80% at 50% 0%, var(--surface-2) 0%, var(--bg) 40%, var(--bg-2) 100%);
}
.main { padding: 22px 28px 40px; min-width: 0; }
.topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 16px; flex-wrap: wrap; }
.topbar h1 { font-size: 28px; font-weight: 600; letter-spacing: -0.025em; margin: 0; line-height: 1.1; }
.topbar .sub { font-size: 14px; color: var(--ink-2); margin-top: 4px; }
.topbar-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.ibtn { appearance: none; border: 1px solid var(--hairline-2); background: var(--surface); color: var(--ink); font: inherit; font-size: 13px; font-weight: 500; padding: 9px 14px; border-radius: 12px; display: inline-flex; align-items: center; gap: 8px; cursor: pointer; box-shadow: 0 1px 2px rgba(26,29,36,0.04); text-decoration: none; white-space: nowrap; }
.ibtn:hover { background: var(--surface-2); }
.ibtn .ic { width: 15px; height: 15px; color: var(--ink-2); }
.ibtn.primary { background: var(--navy); color: #fff; border-color: var(--navy); box-shadow: var(--shadow-btn); }
.ibtn.primary .ic { color: var(--amber-2); }
.ibtn.primary:hover { background: var(--navy-2); }
.ic { display: inline-block; vertical-align: middle; flex-shrink: 0; }

.pg-layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-items: start; }
.pg-layout.with-panel { grid-template-columns: minmax(0, 1fr) 360px; }
.pg-card { background: var(--surface); border: 1px solid var(--hairline); border-radius: var(--r-lg); box-shadow: var(--shadow-card); overflow: hidden; min-width: 0; }

.pg-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 14px 16px 10px; }
.pg-search { display: inline-flex; align-items: center; gap: 6px; background: var(--surface-2); border: 1px solid var(--hairline-2); border-radius: 999px; padding: 0 12px; height: 32px; min-width: 240px; flex: 0 1 320px; }
.pg-search:focus-within { border-color: var(--navy); box-shadow: 0 0 0 3px var(--navy-soft); }
.pg-search .ic { color: var(--ink-3); }
.pg-search input { border: 0; outline: none; background: transparent; font: inherit; font-size: 13px; color: var(--ink); width: 100%; }
.pg-search input::placeholder { color: var(--ink-3); }
.pg-x { appearance: none; border: 0; background: transparent; color: var(--ink-3); cursor: pointer; padding: 0; display: inline-flex; align-items: center; }
.pg-x:hover { color: var(--red); }
.pg-chipbtn { appearance: none; border: 1px solid var(--hairline-2); background: var(--surface); color: var(--ink-2); font: inherit; font-size: 12px; font-weight: 600; padding: 0 12px; height: 32px; border-radius: 999px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.pg-chipbtn:hover { background: var(--surface-2); color: var(--ink); }
.pg-chipbtn[aria-pressed="true"] { background: var(--navy); border-color: var(--navy); color: #fff; }
.pg-chipbtn[aria-pressed="true"] .ic { color: var(--amber-2); }
.pg-chipbtn .ic { width: 13px; height: 13px; }
.pg-chipbtn.amber { background: var(--amber-soft); border-color: rgba(232,154,60,0.3); color: var(--amber); }
.pg-chipbtn.amber:hover { background: rgba(232,154,60,0.22); }
.pg-select { appearance: none; border: 1px solid var(--hairline-2); background: var(--surface); color: var(--ink-2); font: inherit; font-size: 12px; font-weight: 600; height: 32px; padding: 0 28px 0 12px; border-radius: 999px; cursor: pointer; background-image: linear-gradient(45deg, transparent 50%, var(--ink-3) 50%), linear-gradient(135deg, var(--ink-3) 50%, transparent 50%); background-position: calc(100% - 15px) 14px, calc(100% - 10px) 14px; background-size: 5px 5px; background-repeat: no-repeat; }
.pg-select.on { background-color: var(--navy); color: #fff; border-color: var(--navy); }
.pg-toggle { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: var(--ink-2); font-weight: 600; cursor: pointer; user-select: none; padding: 0 4px; background: none; border: 0; font-family: inherit; }
.pg-toggle .switch { width: 32px; height: 18px; border-radius: 999px; background: var(--hairline-2); position: relative; transition: background 160ms; }
.pg-toggle .switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: white; box-shadow: 0 1px 2px rgba(0,0,0,0.2); transition: transform 200ms ease; }
.pg-toggle.on .switch { background: var(--navy); }
.pg-toggle.on .switch::after { transform: translateX(14px); }
.pg-spacer { flex: 1; }
.pg-count { font-size: 12px; color: var(--ink-2); font-weight: 500; white-space: nowrap; }
.pg-count b { color: var(--ink); font-weight: 700; font-variant-numeric: tabular-nums; }

.pg-chips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 0 16px 10px; }
.pg-fchip { display: inline-flex; align-items: center; gap: 6px; padding: 4px 6px 4px 10px; border-radius: 999px; background: var(--navy-soft); color: var(--navy); font-size: 12px; font-weight: 600; max-width: 340px; }
[data-theme="dark"] .pg-fchip { color: var(--amber-2); }
.pg-fchip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pg-fchip button { appearance: none; border: 0; background: transparent; color: inherit; cursor: pointer; display: inline-flex; padding: 2px; border-radius: 999px; opacity: 0.7; }
.pg-fchip button:hover { opacity: 1; background: rgba(31,42,68,0.1); }
.pg-clear { appearance: none; border: 0; background: none; color: var(--red); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; padding: 4px 6px; }
.pg-note { margin: 0 16px 10px; padding: 8px 12px; border-radius: 12px; background: var(--amber-soft); color: var(--amber); font-size: 12px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
.pg-note button { appearance: none; border: 0; background: none; color: inherit; font: inherit; text-decoration: underline; cursor: pointer; padding: 0; }
.pg-review { font-size: 12px; font-weight: 600; color: var(--amber); text-decoration: none; display: inline-flex; align-items: center; gap: 5px; }
.pg-review:hover { text-decoration: underline; }

.pg-bulk { margin: 0 16px 10px; display: flex; align-items: center; gap: 10px; background: var(--navy); color: white; padding: 8px 12px; border-radius: 12px; font-size: 13px; font-weight: 600; box-shadow: var(--shadow-btn); }
.pg-bulk button { appearance: none; border: 1px solid rgba(255,255,255,0.25); background: transparent; color: white; font: inherit; font-size: 12px; font-weight: 600; padding: 5px 12px; border-radius: 999px; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; }
.pg-bulk button:hover { background: rgba(255,255,255,0.1); }
.pg-bulk button.danger { background: var(--red); border-color: var(--red); margin-left: auto; }
.pg-bulk button:disabled { opacity: 0.5; cursor: not-allowed; }

.pg-scroll { overflow: auto; max-height: calc(100vh - 250px); min-height: 260px; border-top: 1px solid var(--hairline); }
.pg-table { border-collapse: separate; border-spacing: 0; width: 100%; font-size: 12.5px; font-variant-numeric: tabular-nums; }
.pg-table thead th { position: sticky; top: 0; z-index: 2; background: var(--surface-2); backdrop-filter: blur(8px); text-align: left; font-size: 10px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-3); padding: 0; border-bottom: 1px solid var(--hairline-2); white-space: nowrap; }
[data-theme="dark"] .pg-table thead th { background: var(--surface-3); }
.pg-th { display: flex; align-items: center; gap: 2px; padding: 7px 4px 7px 8px; }
.pg-th .lbl { appearance: none; border: 0; background: none; font: inherit; color: inherit; letter-spacing: inherit; text-transform: inherit; cursor: pointer; padding: 2px 0; display: inline-flex; align-items: center; gap: 3px; }
.pg-th .lbl:hover { color: var(--ink); }
.pg-th.sorted .lbl { color: var(--navy); }
[data-theme="dark"] .pg-th.sorted .lbl { color: var(--amber-2); }
.pg-th .fbtn { appearance: none; border: 0; background: none; color: var(--ink-3); cursor: pointer; width: 18px; height: 18px; border-radius: 6px; display: inline-flex; align-items: center; justify-content: center; padding: 0; }
.pg-th .fbtn:hover { background: var(--hairline); color: var(--ink); }
.pg-th .fbtn.on { background: var(--navy); color: #fff; }
.pg-th.num { justify-content: flex-end; }
.pg-table tbody td { padding: 0 8px; height: 27px; border-bottom: 1px solid var(--hairline); white-space: nowrap; color: var(--ink); vertical-align: middle; background: var(--surface); }
.pg-table tbody tr:hover td { background: var(--surface-2); }
.pg-table tbody tr.late td { background: rgba(210,83,58,0.045); }
.pg-table tbody tr.late:hover td { background: rgba(210,83,58,0.08); }
.pg-table tbody tr.shipped td { color: var(--ink-3); }
.pg-table tbody tr.sel td { background: var(--navy-soft); }
.pg-table tbody tr.sel td:first-child { box-shadow: inset 3px 0 0 var(--navy); }
[data-theme="dark"] .pg-table tbody tr.sel td:first-child { box-shadow: inset 3px 0 0 var(--amber); }
.pg-table tbody tr.dragging td { opacity: 0.4; }
.pg-table tbody tr.drop-above td { box-shadow: inset 0 2px 0 var(--amber); }
.pg-table tbody tr.drop-below td { box-shadow: inset 0 -2px 0 var(--amber); }
.pg-table tbody tr[draggable="true"] { cursor: grab; }
.pg-table td.num { text-align: right; }
.pg-table td.muted { color: var(--ink-2); }
.pg-table td.clip { max-width: 220px; overflow: hidden; text-overflow: ellipsis; }
.pg-table td.clip.wide { max-width: 260px; }
.pg-table td.code { font-weight: 600; }
.pg-table td.qty { font-weight: 700; color: var(--amber); text-align: right; }
.pg-table td.cbx-cell, .pg-table th.cbx-cell { width: 30px; padding: 0 0 0 10px; }
/* Grid lines between columns and rows (same 1px hairline as the row lines) */
.pg-table tbody td, .pg-table thead th { border-right: 1px solid var(--hairline); }
.pg-table tbody td:last-child, .pg-table thead th:last-child { border-right: 0; }
.pg-table thead th { border-bottom-color: var(--hairline-2); }
/* "Contains" text filter (header menu + right-click menu) */
.pg-pop .ptext { display: flex; align-items: center; gap: 4px; }
.pg-pop .ptext select { font: inherit; font-size: 12px; border: 1px solid var(--hairline-2); border-radius: 8px; padding: 4px 4px; background: var(--surface); color: var(--ink); }
.pg-pop .ptext input { flex: 1; min-width: 0; font: inherit; font-size: 12.5px; border: 1px solid var(--hairline-2); border-radius: 8px; padding: 5px 8px; background: var(--surface); color: var(--ink); outline: none; }
.pg-pop .ptext input:focus { border-color: var(--navy); }
.pg-pop .ptext button { appearance: none; border: 0; background: var(--navy); color: #fff; font: inherit; font-size: 12px; font-weight: 600; border-radius: 8px; padding: 5px 10px; cursor: pointer; }
.pg-pop .ptext button.clr { background: none; color: var(--ink-3); padding: 4px; }
.pg-cellmenu { width: 280px; }
.pg-cellmenu .cm-head { font-size: 10px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-3); padding: 2px 8px 0; }
.pg-rank { display: inline-flex; align-items: center; gap: 4px; color: var(--ink-3); font-weight: 600; font-size: 11.5px; min-width: 44px; }
.pg-rank .grip { opacity: 0.45; }
.pg-rank.manual { color: var(--navy); }
[data-theme="dark"] .pg-rank.manual { color: var(--amber-2); }
tr:hover .pg-rank .grip { opacity: 0.9; }
.pg-cbx { width: 16px; height: 16px; border-radius: 5px; border: 1.5px solid var(--hairline-2); background: var(--surface); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; padding: 0; color: white; vertical-align: middle; }
.pg-cbx.on { background: var(--navy); border-color: var(--navy); }
.pg-cbx.part { background: var(--navy-soft); border-color: var(--navy); }
.pg-cr { display: inline-block; min-width: 38px; text-align: center; padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 700; background: var(--green-soft); color: var(--green); }
.pg-cr.warn { background: var(--amber-soft); color: var(--amber); }
.pg-cr.danger { background: var(--red-soft); color: var(--red); }
.pg-cr.mid { background: var(--yellow-soft); color: var(--yellow); }
.pg-cr.unknown { background: var(--surface-3); color: var(--ink-3); }
.pg-st { display: inline-flex; gap: 4px; }
.pg-st span { font-size: 10px; font-weight: 700; letter-spacing: 0.03em; padding: 1px 7px; border-radius: 999px; background: var(--surface-3); color: var(--ink-2); }
.pg-st .shipped { background: var(--surface-3); color: var(--ink-3); }
.pg-st .ready { background: var(--green-soft); color: var(--green); }
.pg-st .done { background: var(--green-soft); color: var(--green); }
.pg-st .norouting { background: var(--red-soft); color: var(--red); }
.pg-st .batch { background: var(--navy-soft); color: var(--navy); }
[data-theme="dark"] .pg-st .batch { color: var(--amber-2); }
.pg-empty { padding: 40px 20px; text-align: center; color: var(--ink-3); font-size: 13px; }

.pg-pop { position: fixed; z-index: 400; width: 270px; background: var(--surface); border: 1px solid var(--hairline-2); border-radius: 14px; box-shadow: var(--shadow-pop), 0 18px 40px rgba(0,0,0,0.12); padding: 8px; display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; text-transform: none; letter-spacing: normal; }
.pg-pop .sortbtn { appearance: none; border: 0; background: none; font: inherit; color: var(--ink); text-align: left; padding: 6px 8px; border-radius: 8px; cursor: pointer; display: flex; align-items: center; gap: 8px; }
.pg-pop .sortbtn:hover { background: var(--surface-2); }
.pg-pop .sortbtn.on { color: var(--navy); font-weight: 700; }
[data-theme="dark"] .pg-pop .sortbtn.on { color: var(--amber-2); }
.pg-pop hr { border: 0; border-top: 1px solid var(--hairline); margin: 2px 0; }
.pg-pop .psearch { display: flex; align-items: center; gap: 6px; border: 1px solid var(--hairline-2); border-radius: 9px; padding: 0 8px; height: 30px; background: var(--surface-2); }
.pg-pop .psearch:focus-within { border-color: var(--navy); }
.pg-pop .psearch input { border: 0; outline: none; background: transparent; font: inherit; color: var(--ink); width: 100%; }
.pg-pop .plinks { display: flex; gap: 12px; padding: 0 4px; }
.pg-pop .plinks button { appearance: none; border: 0; background: none; font: inherit; font-size: 12px; color: var(--navy); font-weight: 600; cursor: pointer; padding: 0; }
[data-theme="dark"] .pg-pop .plinks button { color: var(--amber-2); }
.pg-pop .plist { max-height: 240px; overflow: auto; border: 1px solid var(--hairline); border-radius: 9px; padding: 4px 0; }
.pg-pop .pitem { display: flex; align-items: center; gap: 8px; padding: 4px 8px; cursor: pointer; color: var(--ink); }
.pg-pop .pitem:hover { background: var(--surface-2); }
.pg-pop .pitem .t { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pg-pop .pitem .t.blank { color: var(--ink-3); font-style: italic; }
.pg-pop .pitem .n { color: var(--ink-3); font-size: 11px; font-variant-numeric: tabular-nums; }
.pg-pop .pmore { padding: 4px 8px; color: var(--ink-3); font-size: 11px; }
.pg-pop .pactions { display: flex; justify-content: flex-end; gap: 6px; }
.pg-pop .pactions button { appearance: none; font: inherit; font-size: 12px; font-weight: 600; padding: 6px 14px; border-radius: 999px; cursor: pointer; border: 1px solid var(--hairline-2); background: var(--surface); color: var(--ink); }
.pg-pop .pactions button.ok { background: var(--navy); border-color: var(--navy); color: #fff; }
.pg-pop .pactions button:disabled { opacity: 0.5; cursor: not-allowed; }

.pg-panel { background: var(--surface); border: 1px solid var(--hairline); border-radius: var(--r-lg); box-shadow: var(--shadow-card); position: sticky; top: 14px; max-height: calc(100vh - 28px); overflow: auto; display: flex; flex-direction: column; }
.pg-panel .phead { padding: 16px 18px 12px; border-bottom: 1px solid var(--hairline); display: flex; gap: 10px; align-items: flex-start; }
.pg-panel .phead .ttl { flex: 1; min-width: 0; }
.pg-panel .phead .id { font-size: 12px; font-weight: 700; color: var(--amber); letter-spacing: 0.02em; }
.pg-panel .phead .id small { color: var(--ink-3); font-weight: 600; margin-left: 6px; }
.pg-panel .phead h3 { margin: 3px 0 0; font-size: 16px; font-weight: 600; letter-spacing: -0.015em; line-height: 1.3; }
.pg-panel .phead .code { font-size: 12px; color: var(--ink-3); margin-top: 2px; }
.pg-panel .pclose { appearance: none; border: 0; background: transparent; width: 30px; height: 30px; border-radius: 8px; color: var(--ink-3); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
.pg-panel .pclose:hover { background: var(--surface-2); color: var(--ink); }
.pg-panel .pbody { padding: 14px 18px 18px; display: flex; flex-direction: column; gap: 14px; }
.pg-panel .kpis { display: flex; gap: 8px; flex-wrap: wrap; }
.pg-panel .kpi { flex: 1 1 80px; background: var(--surface-2); border: 1px solid var(--hairline); border-radius: 12px; padding: 8px 10px; }
.pg-panel .kpi .l { font-size: 10px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-3); }
.pg-panel .kpi .v { font-size: 15px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
.pg-panel .kpi .v small { font-size: 11px; font-weight: 600; color: var(--green); margin-left: 4px; }
.pg-panel .sec { font-size: 10px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; color: var(--ink-3); margin-bottom: -6px; }
.pg-panel dl { display: grid; grid-template-columns: 104px 1fr; gap: 5px 10px; margin: 0; font-size: 12.5px; }
.pg-panel dt { color: var(--ink-3); }
.pg-panel dd { margin: 0; color: var(--ink); font-weight: 500; overflow-wrap: anywhere; }
.pg-panel .crbox { border-radius: 12px; padding: 10px 12px; font-size: 12px; line-height: 1.45; background: var(--green-soft); color: var(--ink-2); }
.pg-panel .crbox b { color: var(--ink); }
.pg-panel .crbox.danger { background: var(--red-soft); }
.pg-panel .crbox.warn { background: var(--amber-soft); }
.pg-panel .crbox.mid { background: var(--yellow-soft); }
.pg-panel .crbox.unknown { background: var(--surface-3); }
.pg-panel .notes { background: var(--surface-2); border: 1px solid var(--hairline); border-radius: 12px; padding: 8px 10px; font-size: 12.5px; white-space: pre-wrap; }
.pg-panel table.tracks { width: 100%; border-collapse: collapse; font-size: 12px; }
.pg-panel table.tracks th { text-align: left; font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--ink-3); font-weight: 600; padding: 4px 6px; border-bottom: 1px solid var(--hairline); }
.pg-panel table.tracks td { padding: 5px 6px; border-bottom: 1px solid var(--hairline); }
.pg-panel .pactions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.pg-panel .pactions .ibtn { justify-content: center; padding: 8px 10px; }
.pg-panel .pactions .ibtn.danger { color: var(--red); border-color: rgba(210,83,58,0.25); background: var(--red-soft); }
.pg-panel .pactions .ibtn.danger .ic { color: var(--red); }
.pg-panel .hint { font-size: 11px; color: var(--ink-3); }

.pg-toast { position: fixed; right: 18px; bottom: 18px; z-index: 5000; background: var(--navy); color: #fff; padding: 12px 16px; border-radius: 12px; font-size: 13px; font-weight: 600; box-shadow: 0 12px 30px rgba(0,0,0,0.25); cursor: pointer; max-width: 380px; }
.pg-toast.err { background: var(--red); }

@media (max-width: 1280px) {
  .pg-layout.with-panel { grid-template-columns: minmax(0, 1fr); }
  .pg-panel { position: fixed; top: 12px; right: 12px; bottom: 12px; width: min(380px, calc(100vw - 24px)); max-height: none; z-index: 150; box-shadow: var(--shadow-pop), 0 20px 50px rgba(0,0,0,0.2); }
}
@media (max-width: 980px) {
  .main { padding: 16px 16px 40px; }
  .pg-search { min-width: 0; flex: 1 1 100%; }
  .pg-scroll { max-height: calc(100vh - 200px); }
}
`

// ---------- filter popover ----------

function FilterPopover({ col, values, selected, sort, anchor, textFilter, onText, onSort, onApply, onClose }) {
  const ref = useRef(null)
  const [q, setQ] = useState('')
  const [txt, setTxt] = useState(textFilter?.text || '')
  const [op, setOp] = useState(textFilter?.op || 'contains')
  const [checked, setChecked] = useState(() => new Set(selected ?? values.map((v) => v.value)))

  useEffect(() => {
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target) && !e.target.closest?.('[data-filter-btn]')) onClose()
    }
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [onClose])

  const needle = q.trim().toLowerCase()
  const shown = needle ? values.filter((v) => v.label.toLowerCase().includes(needle)) : values
  const LIMIT = 400
  const toggle = (v) => setChecked((prev) => {
    const next = new Set(prev)
    if (next.has(v)) next.delete(v); else next.add(v)
    return next
  })
  const selectAll = () => setChecked((prev) => new Set([...prev, ...shown.map((v) => v.value)]))
  const clearAll = () => setChecked((prev) => {
    if (!needle) return new Set()
    const next = new Set(prev)
    shown.forEach((v) => next.delete(v.value))
    return next
  })
  const apply = () => {
    // With a search typed, OK keeps only the ticked values that match it
    // (Excel behaviour); otherwise all-ticked means "no filter".
    const final = needle ? shown.filter((v) => checked.has(v.value)).map((v) => v.value) : [...checked]
    if (!needle && values.every((v) => checked.has(v.value))) onApply(null)
    else onApply(final)
  }

  const left = Math.max(8, Math.min(anchor.left, window.innerWidth - 280))
  const top = Math.min(anchor.bottom + 4, window.innerHeight - 420)
  const asc = sort?.key === col.key && sort.dir === 'asc'
  const desc = sort?.key === col.key && sort.dir === 'desc'
  const isNum = col.type === 'num' || col.type === 'date'

  return (
    <div className="pg-pop" ref={ref} style={{ left, top: Math.max(8, top) }} role="dialog" aria-label={`Filter ${col.label}`}>
      <button type="button" className={`sortbtn ${asc ? 'on' : ''}`} onClick={() => onSort(asc ? null : 'asc')}>
        <ArrowUp size={13} className="ic" /> Sort {isNum ? 'smallest → largest' : 'A → Z'}
      </button>
      <button type="button" className={`sortbtn ${desc ? 'on' : ''}`} onClick={() => onSort(desc ? null : 'desc')}>
        <ArrowDown size={13} className="ic" /> Sort {isNum ? 'largest → smallest' : 'Z → A'}
      </button>
      <hr />
      <div className="ptext" title="Show rows whose text in this column contains a word, e.g. booth">
        <select value={op} onChange={(e) => setOp(e.target.value)} aria-label="Text filter type">
          {Object.entries(TEXT_OPS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
        <input value={txt} onChange={(e) => setTxt(e.target.value)} placeholder="e.g. booth"
          onKeyDown={(e) => { if (e.key === 'Enter') onText({ op, text: txt }) }} aria-label={`${col.label} ${TEXT_OPS[op]}`} />
        <button type="button" onClick={() => onText({ op, text: txt })}>Apply</button>
        {textFilter && <button type="button" className="clr" onClick={() => onText(null)} aria-label="Remove text filter"><X size={12} /></button>}
      </div>
      <hr />
      <div className="psearch">
        <Search size={13} className="ic" style={{ color: 'var(--ink-3)' }} />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search values…"
          onKeyDown={(e) => { if (e.key === 'Enter') apply() }} />
      </div>
      <div className="plinks">
        <button type="button" onClick={selectAll}>Select all</button>
        <button type="button" onClick={clearAll}>Clear</button>
      </div>
      <div className="plist">
        {shown.slice(0, LIMIT).map((v) => (
          <label key={v.value} className="pitem">
            <input type="checkbox" checked={checked.has(v.value)} onChange={() => toggle(v.value)} />
            <span className={`t ${v.value === '' ? 'blank' : ''}`} title={v.label}>{v.label}</span>
            <span className="n">{v.count}</span>
          </label>
        ))}
        {shown.length > LIMIT && <div className="pmore">…{shown.length - LIMIT} more — type to narrow</div>}
        {shown.length === 0 && <div className="pmore">No values</div>}
      </div>
      <div className="pactions">
        <button type="button" onClick={onClose}>Cancel</button>
        <button type="button" className="ok" onClick={apply} disabled={checked.size === 0}>OK</button>
      </div>
    </div>
  )
}

// ---------- right-click menu on a cell ----------
// Filter by what you clicked: only this value, hide it, or a "contains" word
// (pre-filled with the cell text, e.g. edit "KFC Booth Seating 1100" to "booth").

function CellMenu({ menu, col, hasFilter, onOnly, onHide, onText, onClear, onClose }) {
  const ref = useRef(null)
  const [mode, setMode] = useState(null)   // null | 'contains' | 'notContains'
  const [txt, setTxt] = useState(menu.text)
  useEffect(() => {
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose() }
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [onClose])
  const left = Math.max(8, Math.min(menu.x, window.innerWidth - 290))
  const top = Math.max(8, Math.min(menu.y, window.innerHeight - 240))
  const shown = menu.text === '' ? '(Blanks)' : menu.text
  const short = shown.length > 32 ? `${shown.slice(0, 30)}…` : shown
  return (
    <div className="pg-pop pg-cellmenu" ref={ref} style={{ left, top }} role="menu" aria-label={`Filter ${col.label}`}>
      <div className="cm-head">{col.label}</div>
      {!mode ? (
        <>
          <button type="button" className="sortbtn" onClick={onOnly}><Check size={13} className="ic" /> Only “{short}”</button>
          {menu.text !== '' && <button type="button" className="sortbtn" onClick={() => setMode('contains')}><Search size={13} className="ic" /> Contains…</button>}
          {menu.text !== '' && <button type="button" className="sortbtn" onClick={() => setMode('notContains')}><X size={13} className="ic" /> Doesn&apos;t contain…</button>}
          <button type="button" className="sortbtn" onClick={onHide}><X size={13} className="ic" /> Hide “{short}”</button>
          {hasFilter && <><hr /><button type="button" className="sortbtn" onClick={onClear}>Clear {col.label} filter</button></>}
        </>
      ) : (
        <div className="ptext">
          <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Text filter type">
            {Object.entries(TEXT_OPS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
          <input autoFocus value={txt} onChange={(e) => setTxt(e.target.value)} onFocus={(e) => e.target.select()}
            onKeyDown={(e) => { if (e.key === 'Enter') onText({ op: mode, text: txt }) }} aria-label={`${col.label} ${TEXT_OPS[mode]}`} />
          <button type="button" onClick={() => onText({ op: mode, text: txt })}>Apply</button>
        </div>
      )}
    </div>
  )
}

// ---------- row ----------

function Cell({ col, o, ctx }) {
  const k = col.key
  if (k === 'cr') {
    return <td data-col={k}><span className={`pg-cr ${o.cr_band || 'unknown'}`} title={crReason(o) || `CR ${o.cr?.toFixed(2)}`}>{col.text(o, ctx)}</span></td>
  }
  if (k === 'status') {
    const chips = statusChips(o, ctx)
    return <td data-col={k}><span className="pg-st">{chips.map((c) => <span key={c.key} className={c.key}>{c.label}</span>)}</span></td>
  }
  if (k === 'qty') return <td data-col={k} className="qty">{o.qty}</td>
  if (k === 'customer_code') return <td data-col={k} title={o.customer_name || ''}>{o.customer_code}</td>
  if (k === 'product_code') return <td data-col={k} className="code clip" title={o.original_item_code && o.original_item_code !== o.product_code ? `Access item: ${o.original_item_code}` : o.product_code}>{o.product_code}</td>
  if (k === 'product_name') return <td data-col={k} className="muted clip wide" title={o.product_name}>{o.product_name}</td>
  if (k === 'notes') return <td data-col={k} className="muted clip" title={o.notes || ''}>{o.notes}</td>
  if (k === 'group' || k === 'dept') return <td data-col={k} className="muted">{col.text(o, ctx)}</td>
  const cls = col.type === 'num' && k !== 'prod_day' && k !== 'send_day' ? 'num' : ''
  return <td data-col={k} className={cls}>{col.text(o, ctx)}</td>
}

const Row = memo(function Row({
  o, rank, cols, ctx, late, selected, checked, showCheck, draggable, dragging, dropPos,
  onClickRow, onDoubleRow, onCheck, onDragStart, onDragOver, onDrop, onDragEnd, onCellMenu,
}) {
  const cls = [
    late ? 'late' : '', isShipped(o) ? 'shipped' : '', selected ? 'sel' : '',
    dragging ? 'dragging' : '', dropPos ? `drop-${dropPos}` : '',
  ].filter(Boolean).join(' ')
  return (
    <tr
      className={cls}
      data-row-id={o.id}
      draggable={draggable || undefined}
      onClick={(e) => onClickRow(o.id, e)}
      onDoubleClick={() => onDoubleRow(o)}
      onContextMenu={(e) => onCellMenu(e, o)}
      onDragStart={draggable ? (e) => onDragStart(e, o.id) : undefined}
      onDragOver={draggable ? (e) => onDragOver(e, o.id) : undefined}
      onDrop={draggable ? (e) => onDrop(e, o.id) : undefined}
      onDragEnd={draggable ? onDragEnd : undefined}
      title="Click for details · double-click for the parts map · right-click a cell to filter by it"
    >
      {showCheck && (
        <td className="cbx-cell">
          <button type="button" className={`pg-cbx ${checked ? 'on' : ''}`} aria-pressed={checked} aria-label="Select order"
            onClick={(e) => { e.stopPropagation(); onCheck(o.id) }} onDoubleClick={(e) => e.stopPropagation()}>
            {checked && <Check size={11} strokeWidth={3} />}
          </button>
        </td>
      )}
      <td>
        <span className={`pg-rank ${o.priority_rank != null ? 'manual' : ''}`}
          title={o.priority_rank != null ? `Manual rank ${o.priority_rank}` : 'Auto (by CR)'}>
          {draggable && <GripVertical size={13} className="grip" />}
          {rank}
        </span>
      </td>
      {cols.map((c) => <Cell key={c.key} col={c} o={o} ctx={ctx} />)}
    </tr>
  )
})

// ---------- detail panel ----------

function DetailPanel({ order: o, rank, ctx, isBoss, mayEdit, onClose, onEdit, onSplit, onParts, onDelete, onPlanner }) {
  const price = ctx.orderPrices?.get?.(o.id)
  const chips = statusChips(o, ctx)
  const crText = o.cr != null && Number.isFinite(o.cr)
    ? <>CR <b>{o.cr.toFixed(2)}</b> = <b>{o.ttd_days}</b> work day{o.ttd_days === 1 ? '' : 's'} until Send ÷ <b>{o.ttp_days}</b> work day{o.ttp_days === 1 ? '' : 's'} of work{o.bottleneck ? <> (bottleneck <b>{o.bottleneck}</b>, {Math.round(o.total_minutes)} min)</> : null}. Below 1 means it can't make the truck.</>
    : crReason(o)
  return (
    <aside className="pg-panel" aria-label="Order details">
      <div className="phead">
        <div className="ttl">
          <div className="id">{o.ord_nr || o.kwitasie_nr || '—'}{o.ord_nr && o.kwitasie_nr && <small>Kw {o.kwitasie_nr}</small>}</div>
          <h3>{o.product_name}</h3>
          <div className="code">{o.product_code}{o.original_item_code && o.original_item_code !== o.product_code ? ` · Access: ${o.original_item_code}` : ''}</div>
        </div>
        <button type="button" className="pclose" onClick={onClose} aria-label="Close details (Esc)"><X size={17} /></button>
      </div>
      <div className="pbody">
        <div className="kpis">
          <div className="kpi"><div className="l">Qty</div><div className="v">{o.qty}{o.qty_done ? <small>{o.qty_done} done</small> : null}</div></div>
          <div className="kpi"><div className="l">Priority</div><div className="v">#{rank}<small style={{ color: 'var(--ink-3)' }}>{o.priority_rank != null ? 'manual' : 'by CR'}</small></div></div>
          <div className="kpi"><div className="l">CR</div><div className="v"><span className={`pg-cr ${o.cr_band || 'unknown'}`}>{o.cr != null && Number.isFinite(o.cr) ? o.cr.toFixed(1) : 'n/a'}</span></div></div>
        </div>

        <div className={`crbox ${o.cr_band || 'unknown'}`}>{crText}</div>

        {mayEdit && (
          <div className="pactions">
            <button type="button" className="ibtn" onClick={() => onEdit(o)}><Edit size={14} className="ic" /> Edit</button>
            <button type="button" className="ibtn" onClick={() => onSplit(o)} disabled={!(o.qty > 1)} title={o.qty > 1 ? 'Split into batches' : 'Qty must be more than 1'}><Split size={14} className="ic" /> Split</button>
            <button type="button" className="ibtn" onClick={() => onParts(o)}><Package size={14} className="ic" /> Parts map</button>
            <button type="button" className="ibtn" onClick={onPlanner}><ExternalLink size={14} className="ic" /> Planner</button>
            <button type="button" className="ibtn danger" onClick={() => onDelete(o)} style={{ gridColumn: '1 / -1' }}><Trash2 size={14} className="ic" /> Delete order</button>
          </div>
        )}
        {!mayEdit && (
          <div className="pactions">
            <button type="button" className="ibtn" onClick={() => onParts(o)} style={{ gridColumn: '1 / -1' }}><Package size={14} className="ic" /> Parts map</button>
          </div>
        )}

        <div className="sec">Order</div>
        <dl>
          <dt>Customer</dt><dd>{o.customer_code}{o.customer_name && o.customer_name !== o.customer_code ? ` — ${o.customer_name}` : ''}</dd>
          <dt>Ord #</dt><dd>{o.ord_nr || '—'}</dd>
          <dt>Kwitasie</dt><dd>{o.kwitasie_nr || '—'}</dd>
          <dt>Group</dt><dd>{o.group || '—'}</dd>
          <dt>Dept</dt><dd>{deptText(o) || '—'}</dd>
          {isBoss && <><dt>Price</dt><dd>{price != null ? formatPrice(price) : '—'}</dd></>}
          <dt>Status</dt><dd>{chips.length ? <span className="pg-st">{chips.map((c) => <span key={c.key} className={c.key}>{c.label}</span>)}</span> : (o.status || 'pending')}</dd>
          {o.batch_count > 1 && <><dt>Batch</dt><dd>{o.batch_index} of {o.batch_count}</dd></>}
        </dl>

        <div className="sec">Dates</div>
        <dl>
          <dt>Production</dt><dd>{o.prod_week != null ? `Wk ${o.prod_week} · ${dayName(o.prod_day) || '—'}` : 'Unscheduled'}</dd>
          <dt>Send</dt><dd>{o.send_week != null ? `Wk ${o.send_week} · ${dayName(o.send_day) || '—'}` : '—'}{o.send_date ? ` (${formatDate(o.send_date)})` : ''}</dd>
          <dt>Ordered</dt><dd>{formatDate(o.order_date) || '—'}</dd>
          <dt>Requested</dt><dd>{formatDate(o.requested_date) || '—'}</dd>
          <dt>Due</dt><dd>{formatDate(o.due_date) || '—'}</dd>
          {o.baseline_prod_week != null && <><dt>Baseline</dt><dd>Wk {o.baseline_prod_week} · {dayName(o.baseline_prod_day)}{o.reschedule_count ? ` · moved ${o.reschedule_count}×` : ''}</dd></>}
          {o.ready_for_dispatch_at && <><dt>Ready</dt><dd>{formatDate(o.ready_for_dispatch_at)}</dd></>}
          {o.shipped_at && <><dt>Shipped</dt><dd>{formatDate(o.shipped_at)}</dd></>}
        </dl>

        {o.tracks && o.tracks.length > 0 && (
          <>
            <div className="sec">Tracks</div>
            <table className="tracks">
              <thead><tr><th>Dept</th><th>Start</th><th>Bottleneck</th><th>Status</th></tr></thead>
              <tbody>
                {o.tracks.map((t) => (
                  <tr key={t.department}>
                    <td>{t.department === 'dispatch' ? 'Dispatch' : t.department === 'steel' ? 'Steel' : t.department}</td>
                    <td>{t.prod_week != null ? `Wk ${t.prod_week} ${dayName(t.prod_day)}` : '—'}</td>
                    <td>{t.bottleneck || '—'}</td>
                    <td>{t.status || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}

        {o.notes && (<><div className="sec">Notes</div><div className="notes">{o.notes}</div></>)}
        <div className="hint">↑/↓ move · Enter opens · Esc closes · double-click a row for the parts map</div>
      </div>
    </aside>
  )
}

// ---------- screen ----------

export default function PriorityScreen() {
  const [view, setView] = useState(() => (readJSON(VIEW_KEY) === 'classic' ? 'classic' : 'grid'))
  const switchView = (v) => { setView(v); writeJSON(VIEW_KEY, v) }
  if (view === 'classic') return <PriorityClassic onSwitchView={() => switchView('grid')} />
  return <PriorityGrid onClassic={() => switchView('classic')} />
}

function PriorityGrid({ onClassic }) {
  const {
    enrichedOrders, loading, error, orderPrices, productionCompleteByOrderId,
    applyOrderInsert, applyOrdersDelete, applyOrdersPatch,
    partsByProduct, stepsByPart, productByCode, machineByName, holidaySet, reload,
  } = useAppData()
  const navigate = useNavigate()
  const user = getCurrentUser()
  const role = user?.role
  const isBoss = role === 'Boss'
  const mayEdit = canEdit(role)
  const { confirm, dialog: confirmDialog } = useConfirm()

  // ----- persisted filter / sort state -----
  const [grid, setGrid] = useState(() => loadGridState(user?.id))
  const { filters, textFilters, sort, search, quick, showShipped } = grid
  useEffect(() => { writeJSON(stateKey(user?.id), grid) }, [grid, user?.id])
  const patchGrid = useCallback((patch) => setGrid((g) => ({ ...g, ...(typeof patch === 'function' ? patch(g) : patch) })), [])

  // ----- ui state -----
  const [selectedId, setSelectedId] = useState(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [checked, setChecked] = useState(() => new Set())
  const [popover, setPopover] = useState(null) // { key, anchor }
  const [dragId, setDragId] = useState(null)
  const [dropTarget, setDropTarget] = useState(null) // { id, pos }
  const [editingOrder, setEditingOrder] = useState(null)
  const [creatingNew, setCreatingNew] = useState(false)
  const [viewingPartsCode, setViewingPartsCode] = useState(null)
  const [splittingOrder, setSplittingOrder] = useState(null)
  const [splitSaving, setSplitSaving] = useState(false)
  const [splitError, setSplitError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState(null) // { msg, err }

  const showToast = useCallback((msg, err = false) => setToast({ msg, err, at: Date.now() }), [])
  useEffect(() => {
    if (!toast) return undefined
    const t = setTimeout(() => setToast(null), toast.err ? 8000 : 4500)
    return () => clearTimeout(t)
  }, [toast])

  // ----- derived data -----
  const ctx = useMemo(() => ({ orderPrices, productionCompleteByOrderId }), [orderPrices, productionCompleteByOrderId])
  const cols = useMemo(() => visibleColumns(role), [role])
  const colKeys = useMemo(() => new Set(cols.map((c) => c.key)), [cols])
  const today = useMemo(() => new Date(), [])
  const todayStr = useMemo(() => todayISO(today), [today])
  const currentWeek = useMemo(() => isoWeekOf(today), [today])

  const rankable = useMemo(() => enrichedOrders.filter((o) => !o.needs_review), [enrichedOrders])
  const reviewCount = enrichedOrders.length - rankable.length
  const priorityPos = useMemo(() => new Map(sortPriority(rankable).map((o, i) => [o.id, i + 1])), [rankable])
  const hasManualRanks = useMemo(() => rankable.some((o) => o.priority_rank != null), [rankable])
  const baseRows = useMemo(() => (showShipped ? rankable : rankable.filter((o) => !isShipped(o))), [rankable, showShipped])
  const sendWeeks = useMemo(() => {
    const m = new Map()
    baseRows.forEach((o) => { if (o.send_week != null) m.set(o.send_week, (m.get(o.send_week) || 0) + 1) })
    return [...m.entries()].sort((a, b) => a[0] - b[0])
  }, [baseRows])
  const activeFilters = useMemo(() => {
    const out = {}
    Object.entries(filters).forEach(([k, v]) => { if (colKeys.has(k) && Array.isArray(v)) out[k] = v })
    return out
  }, [filters, colKeys])
  const activeText = useMemo(() => {
    const out = {}
    Object.entries(textFilters || {}).forEach(([k, f]) => { if (colKeys.has(k) && f && String(f.text || '').trim()) out[k] = f })
    return out
  }, [textFilters, colKeys])
  const preColumn = useMemo(() => {
    const q = applyQuickFilters(baseRows, quick, { today })
    return search.trim() ? q.filter((o) => matchesSearch(o, search)) : q
  }, [baseRows, quick, search, today])
  const filtered = useMemo(() => applyTextFilters(applyColumnFilters(preColumn, activeFilters, ctx), activeText, ctx), [preColumn, activeFilters, activeText, ctx])
  const effSort = sort && colKeys.has(sort.key) ? sort : null
  const rows = useMemo(() => sortRows(filtered, effSort, ctx), [filtered, effSort, ctx])
  const totalPcs = useMemo(() => rows.reduce((s, o) => s + (o.qty || 0), 0), [rows])
  const canDrag = mayEdit && !effSort
  const selectedOrder = useMemo(() => (selectedId ? enrichedOrders.find((o) => o.id === selectedId) || null : null), [enrichedOrders, selectedId])
  const anyFilter = Object.keys(activeFilters).length > 0 || Object.keys(activeText).length > 0 || !!search.trim() || quick.thisWeek || quick.late || quick.noRouting || quick.sendWeek != null

  const popoverCol = popover ? columnByKey.get(popover.key) : null
  const popoverValues = useMemo(() => {
    if (!popoverCol) return []
    const others = applyTextFilters(applyColumnFilters(preColumn, activeFilters, ctx, popoverCol.key), activeText, ctx, popoverCol.key)
    return distinctValues(others, popoverCol, ctx)
  }, [popoverCol, preColumn, activeFilters, activeText, ctx])

  // ----- handlers -----
  const setColumnFilter = (key, values) => patchGrid((g) => {
    const next = { ...g.filters }
    if (values == null) delete next[key]; else next[key] = values
    return { filters: next }
  })
  // "contains booth" — null / empty text removes the column's text filter.
  const setTextFilter = (key, f) => patchGrid((g) => {
    const next = { ...(g.textFilters || {}) }
    if (!f || !String(f.text || '').trim()) delete next[key]
    else next[key] = { op: f.op === 'notContains' ? 'notContains' : 'contains', text: String(f.text).trim() }
    return { textFilters: next }
  })
  const clearAll = () => patchGrid({ filters: {}, textFilters: {}, search: '', quick: EMPTY_QUICK })
  const toggleQuick = (k) => patchGrid((g) => ({ quick: { ...g.quick, [k]: !g.quick[k] } }))

  const onClickRow = useCallback((id) => { setSelectedId(id); setPanelOpen(true) }, [])
  const onDoubleRow = useCallback((o) => { if (o?.product_code) setViewingPartsCode(o.product_code) }, [])
  // Right-click a cell → filter by it (only / hide / contains).
  const [cellMenu, setCellMenu] = useState(null)   // { x, y, key, text, fkey }
  const onCellMenu = useCallback((e, o) => {
    const td = e.target.closest?.('td[data-col]')
    const col = td && columnByKey.get(td.dataset.col)
    if (!col) return
    e.preventDefault()
    setPopover(null)
    setCellMenu({ x: e.clientX, y: e.clientY, key: col.key, text: col.text(o, ctx) || '', fkey: filterKeyOf(col, o, ctx) })
  }, [ctx])
  const cellMenuCol = cellMenu ? columnByKey.get(cellMenu.key) : null
  const hideValue = (key, fkey) => {
    const col = columnByKey.get(key)
    const base = activeFilters[key]
      ?? distinctValues(applyTextFilters(applyColumnFilters(preColumn, activeFilters, ctx, key), activeText, ctx, key), col, ctx).map((v) => v.value)
    setColumnFilter(key, base.filter((v) => v !== fkey))
  }
  const onCheck = useCallback((id) => setChecked((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  }), [])

  const rowIndex = useMemo(() => new Map(rows.map((o, i) => [o.id, i])), [rows])
  const onDragStart = useCallback((e, id) => {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', id)
    setDragId(id)
  }, [])
  const onDragOver = useCallback((e, id) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (dragId == null || dragId === id) { setDropTarget((cur) => (cur ? null : cur)); return }
    const pos = rowIndex.get(id) < rowIndex.get(dragId) ? 'above' : 'below'
    setDropTarget((cur) => (cur && cur.id === id && cur.pos === pos ? cur : { id, pos }))
  }, [rowIndex, dragId])
  const onDragEnd = useCallback(() => { setDragId(null); setDropTarget(null) }, [])
  const onDrop = useCallback((e, toId) => {
    e.preventDefault()
    const fromId = e.dataTransfer.getData('text/plain')
    setDragId(null)
    setDropTarget(null)
    if (!fromId || fromId === toId) return
    const toIndex = rows.findIndex((o) => o.id === toId)
    const { updates } = computeRankUpdates(rankable, rows, fromId, toIndex)
    if (updates.length === 0) return
    const byId = new Map(rankable.map((o) => [o.id, o]))
    const previous = updates.map((u) => ({ id: u.id, priority_rank: byId.get(u.id)?.priority_rank ?? null }))
    applyOrdersPatch(updates) // optimistic
    saveOrderRanks(updates).catch((err) => {
      applyOrdersPatch(previous)
      showToast(`Priority not saved — ${err.message}`, true)
    })
  }, [rows, rankable, applyOrdersPatch, showToast])

  const handleResetRanks = async () => {
    const ranked = rankable.filter((o) => o.priority_rank != null)
    if (ranked.length === 0) return
    const ok = await confirm({
      title: 'Reset priority to CR?',
      body: `Clears the manual rank on ${ranked.length} order${ranked.length === 1 ? '' : 's'}; every order is then sorted by Critical Ratio again.`,
      confirmLabel: 'Reset to CR',
      danger: false,
    })
    if (!ok) return
    const previous = ranked.map((o) => ({ id: o.id, priority_rank: o.priority_rank }))
    applyOrdersPatch(ranked.map((o) => ({ id: o.id, priority_rank: null })))
    try {
      await resetWeekRanks(ranked.map((o) => o.id))
      showToast('Priority reset to CR.')
    } catch (e) {
      applyOrdersPatch(previous)
      showToast(`Reset failed — ${e.message}`, true)
    }
  }

  const runDelete = async (ids, label) => {
    const ok = await confirm({
      title: `Delete ${label}?`,
      body: 'Their schedule entries and tracks are removed too. This cannot be undone.',
      confirmLabel: 'Delete',
    })
    if (!ok) return
    setBusy(true)
    try {
      await deleteOrders(ids)
      applyOrdersDelete(ids)
      setChecked((prev) => { const n = new Set(prev); ids.forEach((id) => n.delete(id)); return n })
      if (ids.includes(selectedId)) { setPanelOpen(false); setSelectedId(null) }
      showToast(`Deleted ${ids.length} order${ids.length === 1 ? '' : 's'}.`)
    } catch (e) {
      showToast(`Delete failed — ${e.message}`, true)
    } finally {
      setBusy(false)
    }
  }
  const handleDeleteOne = (o) => runDelete([o.id], `order ${o.ord_nr || o.kwitasie_nr || ''}`.trim())
  const handleDeleteChecked = () => {
    const ids = [...checked].filter((id) => enrichedOrders.some((o) => o.id === id))
    if (ids.length) runDelete(ids, `${ids.length} order${ids.length === 1 ? '' : 's'}`)
  }

  const handleConfirmSplit = async (batches) => {
    if (!splittingOrder) return
    setSplitSaving(true)
    setSplitError(null)
    try {
      const res = await splitOrder({
        order: splittingOrder,
        batches: batches.map((b) => ({ qty: Number(b.qty) || 0, startDate: b.startDate })),
        maps: { partsByProduct, stepsByPart, productByCode, machineByName, holidaySet, year: new Date().getFullYear() },
      })
      // Orders + tracks + schedule all change — a full reload resyncs them.
      await reload()
      setSplittingOrder(null)
      showToast(`Split into ${res.count} batches · ${res.scheduleInserted} schedule row(s) generated.`)
    } catch (e) {
      setSplitError(e.message || String(e))
    } finally {
      setSplitSaving(false)
    }
  }

  // ----- keyboard -----
  const modalOpen = creatingNew || !!editingOrder || !!splittingOrder || !!viewingPartsCode || !!confirmDialog
  useEffect(() => {
    const onKey = (e) => {
      if (modalOpen || popover) return
      const t = e.target
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (rows.length === 0) return
        e.preventDefault()
        const cur = selectedId != null ? rowIndex.get(selectedId) : undefined
        const next = cur == null ? 0 : Math.max(0, Math.min(rows.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1)))
        setSelectedId(rows[next].id)
      } else if (e.key === 'Enter') {
        if (selectedId) { e.preventDefault(); setPanelOpen(true) }
      } else if (e.key === 'Escape') {
        setPanelOpen(false)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [modalOpen, popover, rows, rowIndex, selectedId])
  useEffect(() => {
    if (!selectedId) return
    document.querySelector(`[data-row-id="${selectedId}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [selectedId])

  // ----- render helpers -----
  const visibleChecked = rows.filter((o) => checked.has(o.id)).length
  const allChecked = rows.length > 0 && visibleChecked === rows.length
  const toggleAllVisible = () => setChecked((prev) => {
    if (allChecked) { const n = new Set(prev); rows.forEach((o) => n.delete(o.id)); return n }
    return new Set([...prev, ...rows.map((o) => o.id)])
  })
  const chipText = (key, vals) => {
    const col = columnByKey.get(key)
    const shown = vals.map((v) => (v === '' ? '(Blanks)' : v))
    return `${col?.label || key}: ${shown.length > 3 ? `${shown.slice(0, 2).join(', ')} +${shown.length - 2}` : shown.join(', ')}`
  }
  const headerClick = (key) => patchGrid((g) => ({ sort: nextSort(g.sort, key) }))
  const panelVisible = panelOpen && !!selectedOrder

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: styles }} />
      <div className="app">
        <Sidebar />
        <main className="main">
          <div className="topbar">
            <div>
              <h1>Priority</h1>
              <div className="sub">
                Every order in one list — filter any column, drag rows to set the order{' '}
                {reviewCount > 0 && (
                  <NavLink to="/reconcile" className="pg-review" title="Orders whose product code still needs matching">
                    · <AlertTriangle size={12} /> {reviewCount} order{reviewCount === 1 ? '' : 's'} need review → Reconcile
                  </NavLink>
                )}
              </div>
            </div>
            <div className="topbar-actions">
              {mayEdit && (
                <button type="button" className="ibtn primary" onClick={() => setCreatingNew(true)}>
                  <Plus size={15} className="ic" /> Add Order
                </button>
              )}
              <NavLink to="/import" className="ibtn"><FileText size={15} className="ic" /> Import CSV</NavLink>
              <button type="button" className="ibtn" onClick={onClassic} title="Switch to the old week-by-week list">
                <LayoutList size={15} className="ic" /> Classic view
              </button>
              <TopbarActions iconSize={15} />
            </div>
          </div>

          <div className={`pg-layout ${panelVisible ? 'with-panel' : ''}`}>
            <div className="pg-card">
              <div className="pg-toolbar">
                <div className="pg-search">
                  <Search size={14} className="ic" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => patchGrid({ search: e.target.value })}
                    placeholder="Search kwitasie, ord, item, product, customer, note, group…"
                  />
                  {search && <button type="button" className="pg-x" onClick={() => patchGrid({ search: '' })} aria-label="Clear search"><X size={13} /></button>}
                </div>
                <button type="button" className="pg-chipbtn" aria-pressed={quick.thisWeek} onClick={() => toggleQuick('thisWeek')} title={`Production week ${currentWeek}`}>
                  <Calendar className="ic" /> This week
                </button>
                <button type="button" className="pg-chipbtn" aria-pressed={quick.late} onClick={() => toggleQuick('late')} title="CR below 1 or Due date passed">
                  <Clock className="ic" /> Late
                </button>
                <button type="button" className="pg-chipbtn" aria-pressed={quick.noRouting} onClick={() => toggleQuick('noRouting')} title="Products without machine steps">
                  <AlertTriangle className="ic" /> No routing
                </button>
                <select
                  className={`pg-select ${quick.sendWeek != null ? 'on' : ''}`}
                  value={quick.sendWeek ?? ''}
                  onChange={(e) => patchGrid((g) => ({ quick: { ...g.quick, sendWeek: e.target.value === '' ? null : Number(e.target.value) } }))}
                  aria-label="Leaving (send) week"
                >
                  <option value="">Leaving week…</option>
                  {sendWeeks.map(([wk, n]) => <option key={wk} value={wk}>Leaving wk {wk} ({n})</option>)}
                </select>
                <button type="button" className={`pg-toggle ${showShipped ? 'on' : ''}`} onClick={() => patchGrid({ showShipped: !showShipped })} aria-pressed={showShipped}>
                  <span className="switch" /> <Truck size={13} /> Show shipped
                </button>
                <span className="pg-spacer" />
                {mayEdit && hasManualRanks && (
                  <button type="button" className="pg-chipbtn amber" onClick={handleResetRanks} title="Clear every manual rank">
                    <RotateCcw className="ic" /> Reset to CR
                  </button>
                )}
                <span className="pg-count"><b>{rows.length}</b> of <b>{baseRows.length}</b> orders · <b>{totalPcs.toLocaleString('en-ZA')}</b> pcs</span>
              </div>

              {anyFilter && (
                <div className="pg-chips">
                  {search.trim() && (
                    <span className="pg-fchip"><span>Search: “{search.trim()}”</span><button type="button" onClick={() => patchGrid({ search: '' })} aria-label="Remove search"><X size={12} /></button></span>
                  )}
                  {quick.thisWeek && <span className="pg-fchip"><span>Prod wk {currentWeek}</span><button type="button" onClick={() => toggleQuick('thisWeek')} aria-label="Remove"><X size={12} /></button></span>}
                  {quick.late && <span className="pg-fchip"><span>Late</span><button type="button" onClick={() => toggleQuick('late')} aria-label="Remove"><X size={12} /></button></span>}
                  {quick.noRouting && <span className="pg-fchip"><span>No routing</span><button type="button" onClick={() => toggleQuick('noRouting')} aria-label="Remove"><X size={12} /></button></span>}
                  {quick.sendWeek != null && <span className="pg-fchip"><span>Leaving wk {quick.sendWeek}</span><button type="button" onClick={() => patchGrid((g) => ({ quick: { ...g.quick, sendWeek: null } }))} aria-label="Remove"><X size={12} /></button></span>}
                  {Object.entries(activeFilters).map(([k, vals]) => (
                    <span key={k} className="pg-fchip" title={vals.map((v) => v || '(Blanks)').join(', ')}>
                      <span>{chipText(k, vals)}</span>
                      <button type="button" onClick={() => setColumnFilter(k, null)} aria-label={`Remove ${k} filter`}><X size={12} /></button>
                    </span>
                  ))}
                  {Object.entries(activeText).map(([k, f]) => (
                    <span key={`t-${k}`} className="pg-fchip">
                      <span>{columnByKey.get(k)?.label} {TEXT_OPS[f.op] || 'contains'} “{f.text}”</span>
                      <button type="button" onClick={() => setTextFilter(k, null)} aria-label={`Remove ${k} text filter`}><X size={12} /></button>
                    </span>
                  ))}
                  <button type="button" className="pg-clear" onClick={clearAll}>Clear all filters</button>
                </div>
              )}

              {mayEdit && effSort && (
                <div className="pg-note">
                  <ArrowDown size={13} /> Sorted by {columnByKey.get(effSort.key)?.label} — dragging is off.
                  <button type="button" onClick={() => patchGrid({ sort: null })}>Back to priority order</button>
                </div>
              )}

              {mayEdit && checked.size > 0 && (
                <div className="pg-bulk">
                  <span>{checked.size} selected</span>
                  <button type="button" onClick={() => setChecked(new Set())} disabled={busy}>Clear</button>
                  <button type="button" className="danger" onClick={handleDeleteChecked} disabled={busy}>
                    <Trash2 size={13} /> {busy ? 'Deleting…' : `Delete ${checked.size}`}
                  </button>
                </div>
              )}

              <div className="pg-scroll">
                <table className="pg-table">
                  <thead>
                    <tr>
                      {mayEdit && (
                        <th className="cbx-cell">
                          <button type="button" className={`pg-cbx ${allChecked ? 'on' : visibleChecked > 0 ? 'part' : ''}`} onClick={toggleAllVisible} aria-label="Select all visible">
                            {allChecked && <Check size={11} strokeWidth={3} />}
                          </button>
                        </th>
                      )}
                      <th>
                        <div className={`pg-th ${!effSort ? 'sorted' : ''}`}>
                          <button type="button" className="lbl" onClick={() => patchGrid({ sort: null })} title="Priority order (manual rank, then CR)"># {!effSort && <ArrowUp size={11} />}</button>
                        </div>
                      </th>
                      {cols.map((c) => {
                        const sorted = effSort?.key === c.key
                        const filteredOn = !!activeFilters[c.key] || !!activeText[c.key]
                        return (
                          <th key={c.key} title={c.title || c.label}>
                            <div className={`pg-th ${sorted ? 'sorted' : ''} ${c.type === 'num' && c.key !== 'prod_day' && c.key !== 'send_day' ? 'num' : ''}`}>
                              <button type="button" className="lbl" onClick={() => headerClick(c.key)}>
                                {c.label}
                                {sorted && (effSort.dir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                              </button>
                              <button
                                type="button"
                                data-filter-btn
                                className={`fbtn ${filteredOn ? 'on' : ''}`}
                                aria-label={`Filter ${c.label}`}
                                onClick={(e) => {
                                  const r = e.currentTarget.getBoundingClientRect()
                                  setPopover((p) => (p && p.key === c.key ? null : { key: c.key, anchor: { left: r.left, bottom: r.bottom } }))
                                }}
                              >
                                <ChevronDown size={12} />
                              </button>
                            </div>
                          </th>
                        )
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((o) => (
                      <Row
                        key={o.id}
                        o={o}
                        rank={priorityPos.get(o.id)}
                        cols={cols}
                        ctx={ctx}
                        late={isLate(o, todayStr)}
                        selected={o.id === selectedId}
                        checked={checked.has(o.id)}
                        showCheck={mayEdit}
                        draggable={canDrag}
                        dragging={dragId === o.id}
                        dropPos={dropTarget && dropTarget.id === o.id ? dropTarget.pos : null}
                        onClickRow={onClickRow}
                        onDoubleRow={onDoubleRow}
                        onCheck={onCheck}
                        onDragStart={onDragStart}
                        onDragOver={onDragOver}
                        onDrop={onDrop}
                        onDragEnd={onDragEnd}
                        onCellMenu={onCellMenu}
                      />
                    ))}
                  </tbody>
                </table>
                {loading && enrichedOrders.length === 0 && <div className="pg-empty">Loading…</div>}
                {error && <div className="pg-empty" style={{ color: 'var(--red)' }}>{error}</div>}
                {!loading && !error && rows.length === 0 && (
                  <div className="pg-empty">
                    {baseRows.length === 0 ? 'No orders yet — import a CSV or add one.' : 'No orders match these filters.'}
                    {anyFilter && <> <button type="button" className="pg-clear" onClick={clearAll}>Clear all filters</button></>}
                  </div>
                )}
              </div>
            </div>

            {panelVisible && (
              <DetailPanel
                order={selectedOrder}
                rank={priorityPos.get(selectedOrder.id)}
                ctx={ctx}
                isBoss={isBoss}
                mayEdit={mayEdit}
                onClose={() => setPanelOpen(false)}
                onEdit={(o) => setEditingOrder(o)}
                onSplit={(o) => { setSplitError(null); setSplittingOrder(o) }}
                onParts={(o) => o.product_code && setViewingPartsCode(o.product_code)}
                onDelete={handleDeleteOne}
                onPlanner={() => navigate('/planner')}
              />
            )}
          </div>
        </main>
      </div>

      {cellMenuCol && (
        <CellMenu
          key={`${cellMenu.key}:${cellMenu.x}:${cellMenu.y}`}
          menu={cellMenu}
          col={cellMenuCol}
          hasFilter={!!activeFilters[cellMenu.key] || !!activeText[cellMenu.key]}
          onOnly={() => { setColumnFilter(cellMenu.key, [cellMenu.fkey]); setCellMenu(null) }}
          onHide={() => { hideValue(cellMenu.key, cellMenu.fkey); setCellMenu(null) }}
          onText={(f) => { setTextFilter(cellMenu.key, f); setCellMenu(null) }}
          onClear={() => { setColumnFilter(cellMenu.key, null); setTextFilter(cellMenu.key, null); setCellMenu(null) }}
          onClose={() => setCellMenu(null)}
        />
      )}

      {popoverCol && (
        <FilterPopover
          key={popoverCol.key}
          col={popoverCol}
          values={popoverValues}
          selected={activeFilters[popoverCol.key]}
          sort={effSort}
          anchor={popover.anchor}
          textFilter={activeText[popoverCol.key]}
          onText={(f) => { setTextFilter(popoverCol.key, f); setPopover(null) }}
          onSort={(dir) => { patchGrid({ sort: dir ? { key: popoverCol.key, dir } : null }); setPopover(null) }}
          onApply={(vals) => { setColumnFilter(popoverCol.key, vals); setPopover(null) }}
          onClose={() => setPopover(null)}
        />
      )}

      {mayEdit && (
        <NewOrderForm
          open={creatingNew || !!editingOrder}
          onClose={() => { setEditingOrder(null); setCreatingNew(false) }}
          onSaved={(row) => { if (row) applyOrderInsert(row) }}
          onDeleted={(id) => applyOrdersDelete([id])}
          defaultDepartment="steel"
          editOrder={editingOrder}
        />
      )}
      {mayEdit && splittingOrder && (
        <SplitOrderModal
          order={splittingOrder}
          saving={splitSaving}
          error={splitError}
          onClose={() => { if (!splitSaving) { setSplittingOrder(null); setSplitError(null) } }}
          onConfirm={handleConfirmSplit}
        />
      )}
      <PartsMapModal productCode={viewingPartsCode} onClose={() => setViewingPartsCode(null)} />
      {toast && (
        <div className={`pg-toast ${toast.err ? 'err' : ''}`} onClick={() => setToast(null)} role="status">{toast.msg}</div>
      )}
      {confirmDialog}
    </>
  )
}
