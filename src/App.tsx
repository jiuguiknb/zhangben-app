import { useEffect, useState, type ReactNode } from 'react'
import { Activity, ArrowDownLeft, ArrowLeftRight, ArrowUpRight, CircleHelp, CreditCard, LayoutDashboard, Plus, RefreshCw, Settings2, Upload, Wallet } from 'lucide-react'

type Account = { id: string; name: string; account_type: string; currency: string; balance: string }
type Transaction = { id: string; kind: string; status: string; account_id: string; amount: string; currency: string; occurred_at: string; note?: string; source?: string; transfer_id?:string }
type ImportRow = { line:number; kind?:string; amount?:string; occurred_at?:string; note?:string|null; errors:string[]; warnings?:string[]; duplicate:boolean }
type ImportBatch = { batch_id:string; filename:string; rows:ImportRow[]; summary:{total:number;valid:number;duplicates:number;errors:number} }
type History = {current:Record<string,unknown>;revisions:{revision:number;before:Record<string,unknown>;after:Record<string,unknown>;reason:string;created_at:string}[];related_transactions:Transaction[]}
type OfflineOperation = {id:string;path:string;body:Record<string,unknown>;created_at:string}

function offlineDatabase():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const request=indexedDB.open('personal-finance-offline',2);request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains('operations'))request.result.createObjectStore('operations',{keyPath:'id'});if(!request.result.objectStoreNames.contains('cache'))request.result.createObjectStore('cache')};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)})}
async function offlineOperations():Promise<OfflineOperation[]>{const db=await offlineDatabase();return new Promise((resolve,reject)=>{const request=db.transaction('operations').objectStore('operations').getAll();request.onsuccess=()=>resolve(request.result as OfflineOperation[]);request.onerror=()=>reject(request.error)})}
async function storeOfflineOperation(operation:OfflineOperation):Promise<void>{const db=await offlineDatabase();return new Promise((resolve,reject)=>{const request=db.transaction('operations','readwrite').objectStore('operations').put(operation);request.onsuccess=()=>resolve();request.onerror=()=>reject(request.error)})}
async function removeOfflineOperation(id:string):Promise<void>{const db=await offlineDatabase();return new Promise((resolve,reject)=>{const request=db.transaction('operations','readwrite').objectStore('operations').delete(id);request.onsuccess=()=>resolve();request.onerror=()=>reject(request.error)})}
async function saveOfflineCache(value:Record<string,unknown>):Promise<void>{const db=await offlineDatabase();return new Promise((resolve,reject)=>{const request=db.transaction('cache','readwrite').objectStore('cache').put(value,'dashboard');request.onsuccess=()=>resolve();request.onerror=()=>reject(request.error)})}
async function readOfflineCache():Promise<Record<string,unknown>|null>{const db=await offlineDatabase();return new Promise((resolve,reject)=>{const request=db.transaction('cache').objectStore('cache').get('dashboard');request.onsuccess=()=>resolve(request.result||null);request.onerror=()=>reject(request.error)})}
type Category = { id: string; name: string; kind: string }
type Dashboard = { coverage: string; asset_balances_by_currency: Record<string, string>; monthly: Record<string, {income:string;expense:string;refund:string;net_expense:string;surplus:string}>; pending_transactions:number; period:{start:string;end:string;timezone:string}; liabilities: null; net_worth: null }

const localDateString = () => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`
}

const money = (value: string, currency: string) => {
  const negative = value.startsWith('-')
  const raw = negative ? value.slice(1) : value
  const match = raw.match(/^(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/)
  if (!match) return `${negative ? '−' : ''}${currency} ${value}`
  const digitsRaw = `${match[1]}${match[2] || ''}`
  const decimalPoint = match[1].length + Number(match[3] || 0)
  const whole = (decimalPoint <= 0 ? '0' : digitsRaw.slice(0, decimalPoint).padEnd(decimalPoint, '0')).replace(/^0+(?=\d)/, '')
  const fraction = decimalPoint <= 0 ? `${'0'.repeat(-decimalPoint)}${digitsRaw}` : digitsRaw.slice(decimalPoint)
  const scale = ({ JPY: 0, KRW: 0, KWD: 3, BHD: 3, OMR: 3, TND: 3 } as Record<string, number>)[currency] ?? 2
  const parts = new Intl.NumberFormat('zh-CN', { style: 'currency', currency }).formatToParts(0)
  const symbol = parts.find(p => p.type === 'currency')?.value ?? currency
  const separator = parts.find(p => p.type === 'decimal')?.value ?? '.'
  const grouped = BigInt(whole || '0').toLocaleString('zh-CN')
  const digits = scale ? `${separator}${fraction.padEnd(scale, '0').slice(0, scale)}` : ''
  return `${negative ? '−' : ''}${symbol}${grouped}${digits}`
}

export default function App() {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [dashboard, setDashboard] = useState<Dashboard | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [connected, setConnected] = useState(false)
  const [showAccount, setShowAccount] = useState(false)
  const [showEntry, setShowEntry] = useState(false)
  const [showServer, setShowServer] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [importBatch, setImportBatch] = useState<ImportBatch | null>(null)
  const [selectedTransaction, setSelectedTransaction] = useState<Transaction | null>(null)
  const [offlineCount,setOfflineCount]=useState(0)
  const [apiBase, setApiBase] = useState(() => localStorage.getItem('finance-api-url') || '')
  const [apiToken, setApiToken] = useState(() => localStorage.getItem('finance-api-token') || '')
  const [entryKind, setEntryKind] = useState('expense')
  const [detailKind, setDetailKind] = useState<string | null>(null)
  const [detailRows, setDetailRows] = useState<Transaction[]>([])
  const apiFetch = (path: string, base = apiBase, token = apiToken, init: RequestInit = {}) => fetch(`${base}${path}`, {
    ...init, headers: { ...(init.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  })
  const refresh = async (base = apiBase, token = apiToken) => {
    setLoading(true); setError('')
    try {
      const [a, t, d, c] = await Promise.all(['/api/v1/accounts', '/api/v1/transactions', '/api/v1/dashboard', '/api/v1/categories'].map(url => apiFetch(url, base, token)))
      if ([a, t, d, c].some(r => r.status === 401)) throw new Error('需要访问密钥。点击右上角设置，填写服务器地址和 .env 中的 APP_SECRET。')
      if (![a, t, d, c].every(r => r.ok)) throw new Error('无法连接服务。Web 本地请先启动 Docker；Android 请在设置中配置服务地址。')
      const [av, tv, dv, cv] = await Promise.all([a.json(), t.json(), d.json(), c.json()])
      setAccounts(av.data); setTransactions(tv.data); setDashboard(dv.data); setCategories(cv.data)
      await saveOfflineCache({accounts:av.data,transactions:tv.data,dashboard:dv.data,categories:cv.data,cached_at:new Date().toISOString()})
      setConnected(true)
    } catch (e) { setConnected(false);try{const cache=await readOfflineCache();if(cache){setAccounts(cache.accounts as Account[]);setTransactions(cache.transactions as Transaction[]);setDashboard(cache.dashboard as Dashboard);setCategories(cache.categories as Category[]);setError(`离线模式：显示 ${new Date(String(cache.cached_at)).toLocaleString('zh-CN')} 缓存的数据。${e instanceof Error?` ${e.message}`:''}`)}else setError(e instanceof Error ? e.message : '读取数据失败。')}catch{setError(e instanceof Error ? e.message : '读取数据失败。')} }
    finally { setLoading(false) }
  }
  useEffect(() => { void refresh() }, [])
  useEffect(()=>{let active=true;const update=()=>void offlineOperations().then(items=>{if(active)setOfflineCount(items.length)});update();const flush=async()=>{if(!navigator.onLine||!apiToken)return;const items=(await offlineOperations()).sort((a,b)=>a.created_at.localeCompare(b.created_at));for(const item of items){try{const response=await apiFetch(item.path,apiBase,apiToken,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':item.id},body:JSON.stringify(item.body)});if(!response.ok)break;await removeOfflineOperation(item.id)}catch{break}}update();if(active)void refresh()};window.addEventListener('online',flush);void flush();return()=>{active=false;window.removeEventListener('online',flush)}},[apiBase,apiToken])

  async function saveAccount(form: FormData) {
    const response = await apiFetch('/api/v1/accounts', apiBase, apiToken, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: form.get('name'), account_type: form.get('account_type'), currency: form.get('currency'), initial_balance: form.get('initial_balance') || '0' }) })
    if (!response.ok) throw new Error('账户保存失败')
    setShowAccount(false); await refresh()
  }
  async function saveEntry(form: FormData) {
    const isTransfer=form.get('kind')==='transfer'
    const payload=isTransfer?{source_account_id:form.get('source_account_id'),destination_account_id:form.get('destination_account_id'),source_amount:form.get('source_amount'),destination_amount:form.get('destination_amount'),occurred_at:new Date(`${String(form.get('occurred_at'))}T12:00:00`).toISOString(),note:form.get('note')||null}:{kind:form.get('kind'),account_id:form.get('account_id'),category_id:form.get('category_id')||null,amount:form.get('amount'),occurred_at:new Date(`${String(form.get('occurred_at'))}T12:00:00`).toISOString(),note:form.get('note')||null}
    const operation:OfflineOperation={id:crypto.randomUUID(),path:isTransfer?'/api/v1/transfers':'/api/v1/transactions',body:payload,created_at:new Date().toISOString()}
    try { const response = await apiFetch(operation.path, apiBase, apiToken, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operation.id }, body: JSON.stringify(operation.body) }); if (!response.ok) { const result=await response.json().catch(()=>({})); throw new Error(result.detail||result.error?.message||'交易保存失败，请检查账户和金额') } }
    catch(error){if(error instanceof TypeError||!navigator.onLine){await storeOfflineOperation(operation);setOfflineCount((count)=>count+1);setShowEntry(false);return}throw error}
    setShowEntry(false); await refresh()
  }
  async function saveServer(form: FormData) {
    const next = String(form.get('server_url') || '').trim().replace(/\/$/, '')
    const key = String(form.get('api_token') || '').trim()
    if (!key) throw new Error('请输入服务器 .env 中的 APP_SECRET。')
    if (next) {
      let parsed: URL
      try { parsed = new URL(next) } catch { throw new Error('服务器地址格式不正确。') }
      if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(parsed.hostname)) throw new Error('远程连接必须使用 HTTPS。')
    }
    localStorage.setItem('finance-api-url', next)
    localStorage.setItem('finance-api-token', key)
    setApiBase(next); setApiToken(key); setShowServer(false); await refresh(next, key)
  }
  async function openDetail(kind: string) {
    setDetailKind(kind)
    if (kind === 'assets') { setDetailRows([]); return }
    if (!dashboard) return
    const query = new URLSearchParams({ limit: '500' })
    if (kind === 'pending') query.set('status', 'pending')
    else { query.set('kind', kind); query.set('start', dashboard.period.start); query.set('end', dashboard.period.end) }
    const response = await apiFetch(`/api/v1/transactions?${query}`, apiBase, apiToken)
    if (response.ok) setDetailRows((await response.json()).data); else setError('明细加载失败，请检查服务连接。')
  }
  const monthTotal = (field: 'income'|'net_expense'|'surplus') => Object.entries(dashboard?.monthly ?? {}).map(([currency, values]) => money(values[field], currency)).join(' · ') || '¥0.00'

  return <div className="shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Activity size={19}/></div><span>moneymap</span></div>
      <div className="nav-label">工作区</div><button className="nav active"><LayoutDashboard size={18}/>财务总览</button><button className="nav" disabled title="账户页面将在后续阶段开放"><Wallet size={18}/>账户</button><button className="nav" disabled title="交易页面将在后续阶段开放"><ArrowLeftRight size={18}/>交易</button><button className="nav" disabled title="预算页面将在后续阶段开放"><CreditCard size={18}/>预算</button>
      <div className="side-bottom"><button className="nav" onClick={() => setShowServer(true)}><Settings2 size={18}/>设置</button><div className="profile"><div className="avatar">我</div><div><b>个人空间</b><small>本地自托管</small></div></div></div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="crumb">工作区 <span>/</span> 财务总览</div><div className="top-actions"><span className="sync"><i data-off={!connected}/>{offlineCount?`待同步 ${offlineCount} 笔`:connected?'服务端已连接':'服务未连接'}</span><button className="icon-button" title="服务器设置" onClick={() => setShowServer(true)}><Settings2 size={17}/></button><button className="icon-button" title="刷新" onClick={() => void refresh()}><RefreshCw size={17}/></button><button className="outline import-button" onClick={() => setShowImport(true)} disabled={!connected}><Upload size={15}/>导入</button><button className="primary" onClick={() => setShowEntry(true)} disabled={!accounts.length}><Plus size={17}/>记一笔</button></div></header>
      <section className="content">
        <div className="page-heading"><div><p className="eyebrow">PERSONAL FINANCE</p><h1>财务总览</h1><p className="subtitle">你的财务状况，一目了然。</p></div><div className="date-chip">{new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' }).format(new Date())}</div></div>
        {error && <div className="notice"><CircleHelp size={18}/><span>{error} 数据不会被假数据替代。</span><button onClick={() => void refresh()}>重试</button></div>}
        <div className="metric-grid">
          <Metric label="总资产" value={dashboard ? Object.entries(dashboard.asset_balances_by_currency).map(([c,v]) => money(v,c)).join(' · ') || '¥0.00' : '—'} note="纳入管理的活跃账户 · 点开明细" icon={<Wallet size={18}/>} tone="green" onClick={()=>void openDetail('assets')} />
          <Metric label="总负债" value="尚未启用" note="负债账户将在后续阶段接入" icon={<CreditCard size={18}/>} tone="rose" />
          <Metric label="净资产" value="尚未启用" note="待资产与负债口径完善" icon={<Activity size={18}/>} tone="blue" />
          <Metric label="本月结余" value={dashboard ? monthTotal('surplus') : '—'} note="收入 − 支出 + 退款 · 点开明细" icon={<ArrowUpRight size={18}/>} tone="amber" onClick={()=>void openDetail('cashflow')} />
          <Metric label="本月收入" value={dashboard ? monthTotal('income') : '—'} note="已入账收入 · 点开明细" icon={<ArrowDownLeft size={18}/>} tone="green" onClick={()=>void openDetail('income')} />
          <Metric label="本月净支出" value={dashboard ? monthTotal('net_expense') : '—'} note="支出扣除关联退款 · 点开明细" icon={<ArrowUpRight size={18}/>} tone="rose" onClick={()=>void openDetail('spending')} />
          <Metric label="预算剩余" value="尚未启用" note="预算模块尚未实现" icon={<Activity size={18}/>} tone="blue" />
          <Metric label="待确认交易" value={dashboard ? String(dashboard.pending_transactions) : '—'} note="尚未进入正式余额 · 点开明细" icon={<CircleHelp size={18}/>} tone="amber" onClick={()=>void openDetail('pending')} />
        </div>
        <div className="section-row"><div><h2>账户余额</h2><p>按账户原币种展示</p></div><button className="text-button" onClick={() => setShowAccount(true)} disabled={!connected}><Plus size={16}/>添加账户</button></div>
        {accounts.length ? <div className="account-grid">{accounts.map((a,i)=><div className="account-card" key={a.id}><div className="account-icon" data-tone={i%3}><Wallet size={19}/></div><div className="account-meta"><b>{a.name}</b><small>{a.account_type} · {a.currency}</small></div><strong>{money(a.balance,a.currency)}</strong></div>)}</div> : <div className="empty-card"><div className="empty-icon"><Wallet size={21}/></div><b>{loading ? '正在读取账户…' : '还没有账户'}</b><span>添加你的现金、银行卡或支付账户，开始建立完整账本。</span><button className="outline" onClick={() => setShowAccount(true)} disabled={!connected}><Plus size={16}/>添加第一个账户</button></div>}
        <div className="section-row transaction-heading"><div><h2>最近交易</h2><p>已入账流水 · 待确认记录不会计入余额</p></div><button className="text-button" disabled title="交易筛选页面将在后续阶段开放">查看全部 <span>→</span></button></div>
        <div className="table-card"><div className="table-head"><span>交易</span><span>账户</span><span>日期</span><span className="right">金额</span></div>{transactions.length ? transactions.slice(0,6).map(t=>{const account=accounts.find(a=>a.id===t.account_id); const positive=['income','refund','transfer_in','opening_balance'].includes(t.kind); const txLabel=t.kind==='income'?'收入':t.kind==='expense'?'支出':t.kind==='transfer_in'?'转入':t.kind==='transfer_out'?'转出':t.kind==='opening_balance'?'期初余额':t.kind; return <button className="transaction transaction-button" key={t.id} onClick={()=>setSelectedTransaction(t)}><span className="tx-title"><span className={positive?'tx-icon positive':'tx-icon'}>{positive?<ArrowDownLeft size={17}/>:<ArrowUpRight size={17}/>}</span><span><b>{t.note || txLabel}</b><small>{t.status==='posted'?'已入账':t.status==='reversed'?'已冲正':'待确认'}</small></span></span><span>{account?.name || '—'}</span><span>{new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric'}).format(new Date(t.occurred_at))}</span><strong className={positive?'amount positive-text':'amount'}>{positive?'+':'−'}{money(t.amount,t.currency)}</strong></button>}) : <div className="table-empty">{loading ? '正在加载交易…' : '添加账户后，记下第一笔收入或支出。'}</div>}</div>
        <footer>财务数据由本地自托管服务管理 <span>·</span> 金额按交易原币种显示 <span>·</span> {dashboard?.coverage==='managed_accounts_only'?'资产口径：纳入管理的账户':''}</footer>
      </section>
    </main>
    {showServer && <Modal title="连接自托管服务" onClose={()=>setShowServer(false)} onSubmit={saveServer}><p className="server-help">远程服务器需启用 HTTPS。访问密钥是服务器 .env 中的 APP_SECRET；请勿分享给他人。</p><label>服务器地址<input name="server_url" type="url" placeholder="https://finance.example.com" defaultValue={apiBase} autoFocus/></label><label>访问密钥<input name="api_token" type="password" autoComplete="current-password" required defaultValue={apiToken}/></label></Modal>}
    {showImport && <ImportDialog accounts={accounts} apiFetch={apiFetch} onClose={()=>setShowImport(false)} onPreview={setImportBatch} />}
    {importBatch && <ImportReview batch={importBatch} apiFetch={apiFetch} onClose={()=>setImportBatch(null)} onDone={async()=>{setImportBatch(null);await refresh()}} />}
    {selectedTransaction && <TransactionInspector transaction={selectedTransaction} apiFetch={apiFetch} onClose={()=>setSelectedTransaction(null)} onChanged={async()=>{setSelectedTransaction(null);await refresh()}} />}
    {detailKind && <DetailsDialog title={detailKind==='assets'?'总资产组成':detailKind==='pending'?'待确认交易':'本月交易明细'} onClose={()=>setDetailKind(null)}>{detailKind==='assets' ? accounts.map(a=><div className="detail-row" key={a.id}><span>{a.name} · {a.currency}</span><b>{money(a.balance,a.currency)}</b></div>) : detailRows.map(t=><div className="detail-row" key={t.id}><span>{t.note || (t.kind==='income'?'收入':t.kind==='expense'?'支出':t.kind==='refund'?'退款':t.kind==='transfer_in'?'转入':t.kind==='transfer_out'?'转出':t.kind)} · {new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric'}).format(new Date(t.occurred_at))}</span><b>{['income','refund','transfer_in','opening_balance'].includes(t.kind)?'+':'−'}{money(t.amount,t.currency)}</b></div>)}{detailKind!=='assets' && detailRows.length===0 && <p className="table-empty">没有符合条件的交易。</p>}</DetailsDialog>}
    {showAccount && <Modal title="添加账户" onClose={()=>setShowAccount(false)} onSubmit={saveAccount}><label>账户名称<input name="name" placeholder="例如：日常银行卡" required autoFocus/></label><label>账户类型<select name="account_type"><option value="cash">现金</option><option value="bank">银行卡</option><option value="payment">第三方支付</option></select></label><label>币种<select name="currency"><option>CNY</option><option>USD</option><option>EUR</option><option>JPY</option></select></label><label>当前余额<input name="initial_balance" inputMode="decimal" placeholder="0.00" defaultValue="0"/></label><small>此金额将记为期初余额流水，可追溯。</small></Modal>}
    {showEntry && <Modal title="记一笔" onClose={()=>setShowEntry(false)} onSubmit={saveEntry}><label>类型<select name="kind" value={entryKind} onChange={e=>setEntryKind(e.target.value)}><option value="expense">支出</option><option value="income">收入</option><option value="transfer">转账</option></select></label>{entryKind==='transfer'?<><label>转出账户<select name="source_account_id" required>{accounts.map(a=><option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}</select></label><label>转入账户<select name="destination_account_id" required>{accounts.map(a=><option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}</select></label><label>转出金额<input name="source_amount" inputMode="decimal" placeholder="0.00" required/></label><label>转入金额<input name="destination_amount" inputMode="decimal" placeholder="0.00" required/></label><small>跨币种转账需分别填写两侧实际金额。</small></>:<><label>账户<select name="account_id" required>{accounts.map(a=><option key={a.id} value={a.id} data-currency={a.currency}>{a.name} · {a.currency}</option>)}</select></label><label>分类<select name="category_id"><option value="">暂不分类</option>{categories.filter(c=>c.kind===entryKind).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label>金额<input name="amount" inputMode="decimal" placeholder="0.00" required/></label></>}<label>日期<input name="occurred_at" type="date" defaultValue={localDateString()} required/></label><label>备注<input name="note" placeholder="可选"/></label></Modal>}
  </div>
}

function Metric({label,value,note,icon,tone,onClick}:{label:string;value:string;note:string;icon:ReactNode;tone:string;onClick?:()=>void}) { return <div className={`metric ${onClick?'metric-clickable':''}`} onClick={onClick} onKeyDown={e=>{if(onClick&&(e.key==='Enter'||e.key===' ')){e.preventDefault();onClick()}}} role={onClick?'button':undefined} tabIndex={onClick?0:undefined}><div className="metric-top"><span>{label}</span><i data-tone={tone}>{icon}</i></div><strong>{value}</strong><small>{note}</small></div> }

function ImportDialog({accounts,apiFetch,onClose,onPreview}:{accounts:Account[];apiFetch:(path:string,base?:string,token?:string,init?:RequestInit)=>Promise<Response>;onClose:()=>void;onPreview:(batch:ImportBatch)=>void}) {
  const [headers,setHeaders]=useState<string[]>([])
  const [file,setFile]=useState<File|null>(null)
  const guess=(words:string[])=>headers.find(h=>words.some(w=>h.toLowerCase().includes(w)))||''
  return <Modal title="导入账单 CSV" onClose={onClose} onSubmit={async form=>{
    if(!file)throw new Error('请选择 CSV 文件')
    const columns:Record<string,string>={date:String(form.get('date')),amount:String(form.get('amount')),type:String(form.get('type'))}
    for(const name of ['note','category','external_id']){const value=String(form.get(name)||'');if(value)columns[name]=value}
    const response=await apiFetch('/api/v1/imports/preview',undefined,undefined,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({filename:file.name,content:await file.text(),account_id:form.get('account_id'),columns})})
    const result=await response.json()
    if(!response.ok)throw new Error(result.detail||result.error?.message||'账单预览失败')
    onPreview(result.data);onClose()
  }}>
    <p className="server-help">支持标准 CSV。原文件会保存在自托管数据库中；预览阶段不会写入交易流水。导入将跳过明显重复项和格式错误行。</p>
    <label>账单文件<input type="file" accept=".csv,text/csv" required onChange={e=>{const next=e.target.files?.[0]||null;setFile(next);if(next)void next.text().then(content=>setHeaders((content.split(/\r?\n/,1)[0]||'').split(',').map(x=>x.replace(/^\uFEFF/, '').replace(/^"|"$/g,'').trim())));else setHeaders([])}}/></label>
    <label>导入到账户<select name="account_id" required>{accounts.map(a=><option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}</select></label>
    {headers.length>0&&<div className="mapping-grid">{[['date','日期',guess(['日期','时间','date','time'])],['amount','金额',guess(['金额','amount'])],['type','类型',guess(['收支','类型','type'])],['note','备注/商户',guess(['商品','商户','备注','说明','name','note'])],['category','分类',guess(['分类','category'])],['external_id','平台交易号',guess(['交易号','订单号','流水号','id'])]].map(([name,label,initial])=><label key={String(name)}>{label}<select name={String(name)} defaultValue={String(initial)} required={['date','amount','type'].includes(String(name))}><option value="">不映射</option>{headers.map(h=><option key={h} value={h}>{h}</option>)}</select></label>)}</div>}
  </Modal>
}

function ImportReview({batch,apiFetch,onClose,onDone}:{batch:ImportBatch;apiFetch:(path:string,base?:string,token?:string,init?:RequestInit)=>Promise<Response>;onClose:()=>void;onDone:()=>Promise<void>}) {
  const [error,setError]=useState(''); const [busy,setBusy]=useState(false); const [status,setStatus]=useState('preview'); const [imported,setImported]=useState(0)
  async function act(action:'confirm'|'undo') { setBusy(true);setError('');try { const response=await apiFetch(`/api/v1/imports/${batch.batch_id}/${action}`,undefined,undefined,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(action==='undo'?{reason:'用户撤销账单导入'}:{})});const result=await response.json();if(!response.ok)throw new Error(result.detail||'操作失败');if(action==='confirm'){setStatus('imported');setImported(result.data.imported)}else{setStatus('undone');await onDone()}} catch(e){setError(e instanceof Error?e.message:'操作失败')}finally{setBusy(false)} }
  return <div className="backdrop"><section className="modal import-review" role="dialog" aria-modal="true"><div className="modal-head"><h2>账单导入预览</h2><button className="close" onClick={onClose}>×</button></div><div className="modal-body"><p className="server-help">{batch.filename} · {batch.summary.total} 行 · 可导入 {batch.summary.valid-batch.summary.duplicates} 行 · 疑似重复 {batch.summary.duplicates} 行 · 错误 {batch.summary.errors} 行</p><div className="import-rows">{batch.rows.map(row=><div className="import-row" key={row.line}><span>第 {row.line} 行 · {row.kind==='income'?'收入':row.kind==='expense'?'支出':'未识别'} · {row.occurred_at?.slice(0,10)||'日期无效'} · {row.note||'无备注'}</span><b>{row.amount||'—'}</b>{(row.duplicate||row.errors.length>0||row.warnings?.length)&&<small>{row.duplicate?'疑似重复；默认跳过。':''} {row.errors.join('；')} {row.warnings?.join('；')}</small>}</div>)}</div>{error&&<p className="form-error">{error}</p>}</div><div className="modal-foot"><button className="outline" onClick={onClose}>关闭</button>{status==='preview'&&<button className="primary" disabled={busy||batch.summary.valid===batch.summary.duplicates} onClick={()=>void act('confirm')}>{busy?'正在入账…':`确认导入 ${batch.summary.valid-batch.summary.duplicates} 笔`}</button>}{status==='imported'&&<><span className="server-help">已入账 {imported} 笔</span><button className="outline danger-button" disabled={busy} onClick={()=>void act('undo')}>{busy?'处理中…':'撤销本次导入'}</button><button className="primary" onClick={()=>void onDone()}>完成</button></>}</div></section></div>
}

function TransactionInspector({transaction,apiFetch,onClose,onChanged}:{transaction:Transaction;apiFetch:(path:string,base?:string,token?:string,init?:RequestInit)=>Promise<Response>;onClose:()=>void;onChanged:()=>Promise<void>}) {
  const [history,setHistory]=useState<History|null>(null);const [error,setError]=useState('');const [operation,setOperation]=useState<'correct'|'reverse'|'restore'|'reverse-transfer'|'restore-transfer'|null>(null)
  useEffect(()=>{let active=true;void apiFetch(`/api/v1/transactions/${transaction.id}/history`).then(async response=>{const result=await response.json();if(!response.ok)throw new Error('无法读取交易历史');if(active)setHistory(result.data)}).catch(e=>{if(active)setError(e instanceof Error?e.message:'读取失败')});return()=>{active=false}},[transaction.id])
  async function submit(form:FormData){const reason=String(form.get('reason')||'').trim();let body:Record<string,string>={reason};if(operation==='correct'){body.amount=String(form.get('amount'));body.note=String(form.get('note')||'');body.occurred_at=new Date(`${String(form.get('occurred_at'))}T12:00:00`).toISOString()}
    const transferAction=operation==='reverse-transfer'||operation==='restore-transfer';const action=operation==='reverse-transfer'?'reverse':operation==='restore-transfer'?'restore':operation;const path=transferAction?`/api/v1/transfers/${transaction.transfer_id}/${action}`:`/api/v1/transactions/${transaction.id}/${action}`
    const response=await apiFetch(path,undefined,undefined,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw new Error(result.detail||result.error?.message||'操作失败');await onChanged()
  }
  const canOperate=['income','expense'].includes(transaction.kind);const isTransfer=['transfer_in','transfer_out'].includes(transaction.kind)
  return <><div className="backdrop"><section className="modal history-modal" role="dialog" aria-modal="true"><div className="modal-head"><h2>交易记录与历史</h2><button className="close" onClick={onClose}>×</button></div><div className="modal-body"><div className="detail-row"><span>交易类型 · 状态</span><b>{transaction.kind} · {transaction.status}</b></div><div className="detail-row"><span>金额 · 币种</span><b>{transaction.amount} {transaction.currency}</b></div><div className="detail-row"><span>发生时间</span><b>{new Date(transaction.occurred_at).toLocaleString('zh-CN')}</b></div>{history?.revisions.map(rev=><article className="history-event" key={rev.revision}><b>第 {rev.revision} 次修订 · {rev.reason}</b><small>{new Date(rev.created_at).toLocaleString('zh-CN')}</small><pre>{JSON.stringify({before:rev.before,after:rev.after},null,2)}</pre></article>)}{history?.related_transactions.map(item=><div className="detail-row" key={item.id}><span>{item.source} · {item.kind} · {item.status}</span><b>{item.amount} {item.currency}</b></div>)}{error&&<p className="form-error">{error}</p>}{!history&&!error&&<p className="table-empty">读取完整历史…</p>}</div><div className="modal-foot"><button className="outline" onClick={onClose}>关闭</button>{canOperate&&transaction.status==='posted'&&<><button className="outline" onClick={()=>setOperation('correct')}>更正</button><button className="outline danger-button" onClick={()=>setOperation('reverse')}>冲正</button></>}{canOperate&&transaction.status==='reversed'&&<button className="outline" onClick={()=>setOperation('restore')}>恢复</button>}{isTransfer&&transaction.status==='posted'&&<button className="outline danger-button" onClick={()=>setOperation('reverse-transfer')}>冲正转账</button>}{isTransfer&&transaction.status==='reversed'&&<button className="outline" onClick={()=>setOperation('restore-transfer')}>恢复转账</button>}</div></section></div>{operation&&<Modal title={operation==='correct'?'更正交易':operation.includes('reverse')?'冲正交易':'恢复交易'} onClose={()=>setOperation(null)} onSubmit={submit}><label>操作原因<input name="reason" required minLength={1} maxLength={500}/></label>{operation==='correct'&&<><label>更正后金额<input name="amount" inputMode="decimal" defaultValue={transaction.amount} required/></label><label>交易日期<input name="occurred_at" type="date" defaultValue={transaction.occurred_at.slice(0,10)} required/></label><label>备注<input name="note" defaultValue={transaction.note||''}/></label></>}</Modal>}</>
}
function Modal({title,onClose,onSubmit,children}:{title:string;onClose:()=>void;onSubmit:(form:FormData)=>Promise<void>;children:ReactNode}) { const [error,setError]=useState(''); const [saving,setSaving]=useState(false); return <div className="backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}><form className="modal" onSubmit={async e=>{e.preventDefault();setSaving(true);setError('');try{await onSubmit(new FormData(e.currentTarget))}catch(err){setError(err instanceof Error?err.message:'保存失败')}finally{setSaving(false)}}}><div className="modal-head"><h2>{title}</h2><button type="button" className="close" onClick={onClose}>×</button></div><div className="modal-body">{children}{error&&<p className="form-error">{error}</p>}</div><div className="modal-foot"><button type="button" className="outline" onClick={onClose}>取消</button><button className="primary" disabled={saving}>{saving?'保存中…':'保存'}</button></div></form></div> }
function DetailsDialog({title,onClose,children}:{title:string;onClose:()=>void;children:ReactNode}) { return <div className="backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}><section className="modal details-modal" role="dialog" aria-modal="true"><div className="modal-head"><h2>{title}</h2><button type="button" className="close" onClick={onClose}>×</button></div><div className="modal-body">{children}</div><div className="modal-foot"><button className="outline" onClick={onClose}>关闭</button></div></section></div> }
