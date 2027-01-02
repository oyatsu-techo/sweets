// 画面の処理。ZIP・検査・突き合わせは core.js、端末への保存は db.js。
import * as DB from './db.js';
import {APP_ID, SCHEMA_VERSION, APP_VERSION, localDate, normalizeSearch, digits, safeText, validateRow, validateData,
  makeZip, readZip, mergeRecords, timeMs, splitPhotos, readReceipt, readReceiptItems, findPhone, cleanAddress} from './core.js';

const $ = s => document.querySelector(s);
const view = $('#view');
const LOCAL_KEYS = ['pending', 'everShared', 'localNew', 'thumb', 'fullImage'];   // ZIPに入れない、端末だけの項目
const FIELD_NAMES = {name: '名前', price: '値段', rating: '評価', visitDate: '訪問日', isClosed: '閉店の印', shopId: '店', itemId: '商品', visitId: '訪問'};
let state = null;        // 端末にある全記録（消す依頼中の写真は除く）
let removedPhotos = [];  // 端末では消したが、PCではまだ消えていない写真
let prepared = [];       // 送信用ZIP
let part = 0;            // 次に送るZIPの番号
let allSent = false;
let screenNo = 0;        // 画面を切り替えるたびに増える。古い画面の後始末に使う
let imageUrls = [];

const uuid = () => DB.id();
const iso = () => new Date().toISOString();
const deletable = row => !!row?.localNew && !row.everShared;    // 一度もZIPに入れていない、この端末で作った記録
const withoutLocal = row => Object.fromEntries(Object.entries(row).filter(([key]) => !LOCAL_KEYS.includes(key)));
const same = (a, b, keys) => !!a && keys.every(key => (a[key] ?? '') === (b[key] ?? ''));

// ---------- 共通 ----------
function say(text) {
  const box = $('#notice');
  box.textContent = text;
  box.classList.add('show');
  clearTimeout(say.timer);
  say.timer = setTimeout(() => box.classList.remove('show'), 6000);
}
function frame(title, body) {
  screenNo++;
  imageUrls.forEach(url => URL.revokeObjectURL(url));
  imageUrls = [];
  shopIcons = new Map();
  view.innerHTML = `<h1>${safeText(title)}</h1>${body}`;
  window.scrollTo(0, 0);
  return screenNo;
}
function imageUrl(bytes) {
  const url = URL.createObjectURL(new Blob([bytes], {type: 'image/jpeg'}));
  imageUrls.push(url);
  return url;
}
const pendingCount = () => Object.values(state).flat().filter(row => row.pending).length + removedPhotos.length;
// 写真を消す。一度でも送った写真は「消す依頼」として残し、次に送ったときPCからも消す
async function removePhoto(photo) {
  if (!confirm(deletable(photo) ? 'この写真を削除しますか？' : 'この写真を削除しますか？\n次に「送る」をしたとき、PCからも消えます。')) return false;
  const {thumb, fullImage, ...rest} = photo;
  await DB.applyBatch([deletable(photo) ? {table: 'photos', id: photo.id, delete: true} : {table: 'photos', row: {...rest, pending: true, removed: true, removedAt: iso()}}]);
  await refresh();
  say(deletable(photo) ? '写真を削除しました' : '写真を削除しました。PCからも消すには「送る」をしてください');
  return true;
}
const savedPhoto = p => `<figure class="photo saved" data-saved="${p.id}">${p.thumb ? `<img class="thumb" alt="保存済みの写真（長押しで削除）" draggable="false" src="${imageUrl(p.thumb)}">` : '<span class="hint">表示できない写真</span>'}</figure>`;
const holdHint = list => list.length ? '<p class="hint hold-hint">写真を長押しすると削除できます</p>' : '';
// 長押し。指が動いたとき（画面を送るとき）と、すぐ離したときは何もしない
function onHold(node, run) {
  let timer = 0, x = 0, y = 0;
  const stop = () => { clearTimeout(timer); node.classList.remove('holding'); };
  node.addEventListener('pointerdown', e => {
    stop(); if (e.button || !e.isPrimary) return;
    x = e.clientX; y = e.clientY;
    node.classList.add('holding');
    timer = setTimeout(() => { stop(); run(); }, 600);
  });
  node.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) stop(); });
  for (const name of ['pointerup', 'pointercancel', 'pointerleave']) node.addEventListener(name, stop);
  node.addEventListener('contextmenu', e => e.preventDefault());
}
async function refresh() {
  state = await DB.all();
  removedPhotos = state.photos.filter(p => p.removed);
  state.photos = state.photos.filter(p => !p.removed);
  const count = pendingCount();
  $('#pending').textContent = `PCで未確認 ${count}件`;
  return count;
}
const stars = n => n ? '★'.repeat(n) + '☆'.repeat(5 - n) : '';
const ratingOptions = (value, empty) => `<option value="">${empty}</option>` +
  [1, 2, 3, 4, 5].map(n => `<option value="${n}" ${Number(value) === n ? 'selected' : ''}>${n} ★</option>`).join('');

// 二度押しで二重に保存しない
function onSubmit(form, save) {
  let busy = false;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    try { await save(); }
    catch (err) { say(`保存できません: ${err.message}`); }
    finally { busy = false; }
  });
}
function parsePrice(raw, label) {
  const text = String(raw ?? '').normalize('NFKC').replace(/[,、\s¥\\]/g, '').replace(/円$/, '');
  if (text === '') return null;
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) throw Error(`${label}の値段は、0以上の整数で入れてください`);
  return Number(text);
}
function recordLabel(table, row) {
  const find = (name, id) => state[name].find(x => x.id === id);
  if (table === 'shops') return row.name || '店';
  if (table === 'items') return row.name || '商品';
  const visit = table === 'visits' ? row : find('visits', row.visitId);
  const visitLabel = `${find('shops', visit?.shopId)?.name || '店'}の${visit?.visitDate || ''}の訪問`;
  if (table === 'visitItems') return `${visitLabel}で買った${find('items', row.itemId)?.name || '商品'}`;
  return table === 'photos' ? `${visitLabel}の写真` : visitLabel;
}
// PC版と同じ条件で検査し、利用者に分かる言葉で知らせる
function check(table, row) {
  try { validateRow(table, row); }
  catch (err) {
    const [, field, reason] = /\.(\w+): (.*)$/.exec(err.message) || [, '', err.message];
    const error = Error(`${recordLabel(table, row)}の${FIELD_NAMES[field] || '内容'}を確認してください（${reason}）`);
    error.table = table;
    error.row = row;
    throw error;
  }
}

// ---------- 検索 ----------
// 店の写真：いちばん新しい訪問の、商品に付いていない写真
function visitsOf(shopId) {
  return state.visits.filter(x => x.shopId === shopId).sort((a, b) => b.visitDate.localeCompare(a.visitDate) || timeMs(b.createdAt) - timeMs(a.createdAt));
}
function shopPhotoOf(shopId) {
  return visitsOf(shopId).map(v => state.photos.find(p => p.visitId === v.id && !p.itemId && p.thumb)).find(Boolean);
}
let shopIcons = new Map();     // 文字を打つたびに写真を読み直さないよう、画面を開いている間は使い回す
function shopIcon(shopId) {
  if (!shopIcons.has(shopId)) {
    const photo = shopPhotoOf(shopId);
    shopIcons.set(shopId, photo ? `<img class="shop-icon" alt="" src="${imageUrl(photo.thumb)}">` : '');
  }
  return shopIcons.get(shopId);
}
async function search() {
  await refresh();
  const draft = await DB.loadDraft();
  const screen = frame('お店を探す', `<div id="draft-box"></div>
    <label>店名・よみ・電話番号・住所・商品名<input id="q" type="search" autocomplete="off" placeholder="入力して検索"></label>
    <div class="actions top-gap"><button id="new-shop">新しい店を登録</button><button class="secondary" id="transfer">送信と読み込み</button></div>
    <p class="hint" id="old-pending"></p><div id="results"></div>`);
  $('#q').addEventListener('input', renderResults);
  $('#new-shop').onclick = () => shopForm();
  $('#transfer').onclick = transfer;
  const old = Object.values(state).flat().filter(row => row.pending && Date.now() - timeMs(row.updatedAt || row.createdAt) > 7 * 86400000).length
    + removedPhotos.filter(p => Date.now() - timeMs(p.removedAt) > 7 * 86400000).length;
  if (old) $('#old-pending').textContent = `PCで未確認のまま7日以上たった記録が ${old}件あります。「送信と読み込み」を開いてください。`;
  renderResults();
  if (draft) showDraftChoice($('#draft-box'), draft, () => { if (screen === screenNo) $('#draft-box').innerHTML = ''; });
}
function renderResults() {
  const term = normalizeSearch($('#q').value), number = digits($('#q').value);
  const found = state.shops.filter(shop => {
    const text = [shop.name, shop.reading, shop.phone, shop.address, ...state.items.filter(i => i.shopId === shop.id).map(i => i.name)].map(normalizeSearch).join('|');
    return !term || text.includes(term) || (!!number && digits(shop.phone).includes(number));
  });
  $('#results').innerHTML = found.map(shop => `<button class="card result full secondary" data-id="${shop.id}"><span class="grow"><b>${safeText(shop.name)}</b>${shop.isClosed ? '　<span class="error">閉店</span>' : ''}
    <span class="hint block">${safeText([shop.reading, shop.address, shop.phone].filter(Boolean).join('　'))}</span></span>${shopIcon(shop.id)}</button>`).join('')
    || '<p class="hint">見つかりません。新しい店を登録できます。</p>';
  $('#results').querySelectorAll('[data-id]').forEach(b => { b.onclick = () => detail(b.dataset.id); });
}

// ---------- 店の詳細 ----------
function detail(id, openVisitId = null) {
  const shop = state.shops.find(x => x.id === id);
  if (!shop) return search();
  const items = state.items.filter(x => x.shopId === id).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  const visits = visitsOf(id);
  frame(shop.name, '');
  // 同じ写真を何度も並べない：店の写真は上に小さく1枚、商品の写真は商品の横に1枚、ほかは訪問を開いたときだけ
  const thumb = p => p ? `<img class="thumb" alt="写真を大きく見る" data-photo="${p.id}" src="${imageUrl(p.thumb)}">` : '';
  const photosOf = v => state.photos.filter(p => p.visitId === v.id && p.thumb);
  const newest = test => visits.map(v => photosOf(v).find(test)).find(Boolean);
  const itemHtml = items.map(i => `<div class="card line">${thumb(newest(p => p.itemId === i.id))}<span class="grow">${safeText(i.name)}${i.price != null ? `　${i.price}円` : ''}${i.memo ? `<span class="hint item-memo">${safeText(i.memo)}</span>` : ''}</span><button class="secondary" data-item="${i.id}">修正</button></div>`).join('');
  const visitHtml = visits.map(v => {
    const left = new Set(photosOf(v)), links = state.visitItems.filter(x => x.visitId === v.id);
    const take = test => { const list = [...left].filter(test); list.forEach(p => left.delete(p)); return list.length ? `<div class="row">${list.map(thumb).join('')}</div>` : ''; };
    const bought = links.map(x => `<div>${safeText(state.items.find(i => i.id === x.itemId)?.name || '商品')}${x.price != null ? `　${x.price}円` : ''}　${stars(x.rating)}　${safeText(x.comment || '')}</div>${take(p => p.itemId === x.itemId)}`).join('');
    return `<details class="card visit" ${v.id === openVisitId ? 'open' : ''}><summary><b>${safeText(v.visitDate.replaceAll('-', '/'))}</b><span class="stars">${stars(v.rating)}</span></summary>
      ${v.impression ? `<p class="text">${safeText(v.impression)}</p>` : ''}${bought}${take(() => true)}<button class="secondary" data-visit="${v.id}">訪問を修正</button></details>`;
  }).join('');
  const shopPhoto = shopPhotoOf(id);
  view.insertAdjacentHTML('beforeend', `<div class="shop-head"><div class="grow">${shop.isClosed ? '<div class="error">閉店</div>' : ''}${shop.address ? `<div>${safeText(shop.address)}${mapLink(shop)}</div>` : ''}<div>${safeText(shop.phone || '')}</div>
    ${shop.memo ? `<div class="text">${safeText(shop.memo)}</div>` : ''}</div>${thumb(shopPhoto)}</div>
    <div class="shop-buttons"><button id="add-visit">訪問を追加</button><button class="secondary" id="edit-shop">店を修正</button><button class="secondary" id="back">検索へ戻る</button></div>
    <h2>訪問</h2>${visitHtml || '<p>訪問記録はまだありません</p>'}
    <div class="heading"><h2>商品</h2><button class="secondary" id="add-item">商品を追加</button></div>${itemHtml || '<p>商品はまだありません</p>'}`);
  $('#add-visit').onclick = () => openVisit(id);
  $('#edit-shop').onclick = () => shopForm(shop);
  $('#add-item').onclick = () => itemForm(id);
  $('#back').onclick = search;
  view.querySelectorAll('[data-item]').forEach(b => { b.onclick = () => itemForm(id, state.items.find(i => i.id === b.dataset.item)); });
  view.querySelectorAll('[data-visit]').forEach(b => { b.onclick = () => openVisit(id, b.dataset.visit); });
  view.querySelectorAll('[data-photo]').forEach(img => { img.onclick = () => zoom(state.photos.find(p => p.id === img.dataset.photo)); });
}
function mapLink(shop) {     // 押したときだけ、店名と住所を付けてGoogleマップを開く
  const url = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(`${shop.name} ${shop.address}`);
  return `<a class="map" href="${url}" target="_blank" rel="noopener noreferrer" aria-label="地図を開く"><svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path fill="#d8283f" d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7z"/><circle cx="12" cy="9" r="2.6" fill="#fff"/></svg></a>`;
}
function zoom(photo) {
  if (!photo) return;
  view.insertAdjacentHTML('beforeend', `<div id="zoom" role="dialog" aria-label="写真"><img alt="写真" src="${imageUrl(photo.fullImage || photo.thumb)}"><button class="secondary">閉じる</button></div>`);
  $('#zoom').onclick = () => $('#zoom').remove();
}
async function showSaved(shopId, message, visitId = null) {
  await refresh();
  detail(shopId, visitId);
  say(message);
}
async function meta(existing) {     // 新規・修正で共通の管理項目
  const now = iso();
  return {id: existing?.id || uuid(), createdAt: existing?.createdAt || now, updatedAt: DB.nowAfter(existing?.updatedAt), updatedBy: await DB.deviceId(),
    pending: true, everShared: existing?.everShared || false, localNew: existing?.localNew ?? true};
}

// ---------- 店と商品の画面の写真 ----------
// 写真は必ず訪問に付くので、選んだ日の訪問に付ける（なければ作る）
const photoField = (label, dateLabel) => `<div class="row" id="form-saved"></div><div class="row" id="form-picked"></div>
    <label>${label}<input id="form-photos" type="file" accept="image/*" multiple></label><div class="hint" id="form-photo-state"></div>
    <div id="form-date" hidden><label>${dateLabel}<input name="visitDate" type="date" value="${localDate()}"></label><p class="hint">この日の訪問に写真を付けます。訪問がまだなければ、自動で作ります。</p></div>`;
function bindPhotoField(form, saved) {
  const picked = [], screen = screenNo, input = $('#form-photos'), saveButton = form.querySelector('.actions button:not([type=button])');
  let shrinking = false;
  const showSaved = () => {
    $('#form-saved').innerHTML = saved.map(savedPhoto).join('') + holdHint(saved);
    $('#form-saved').querySelectorAll('[data-saved]').forEach(b => onHold(b, async () => {
      const photo = saved.find(p => p.id === b.dataset.saved);
      if (saveButton.disabled || !photo || !await removePhoto(photo) || screen !== screenNo) return;
      saved = saved.filter(p => p !== photo);
      // 差し替えなら、前の写真と同じ日の訪問に付ける
      const visit = state.visits.find(v => v.id === photo.visitId);
      if (visit) form.elements.visitDate.value = visit.visitDate;
      showSaved();
    }));
  };
  showSaved();
  const show = (failed = 0) => {
    $('#form-picked').innerHTML = picked.map((p, i) => `<figure class="photo"><img class="thumb" alt="選んだ写真" src="${p.url}"><button type="button" class="secondary" data-form-photo="${i}">外す</button></figure>`).join('');
    $('#form-picked').querySelectorAll('[data-form-photo]').forEach(b => { b.onclick = () => { if (saveButton.disabled) return; picked.splice(Number(b.dataset.formPhoto), 1); show(); }; });
    $('#form-date').hidden = !picked.length;
    if (!shrinking) $('#form-photo-state').textContent = `${picked.length}枚を選んでいます${failed ? `（${failed}枚は読み込めませんでした。選び直してください）` : ''}`;
  };
  input.onchange = async () => {
    const files = [...input.files];
    if (!files.length || shrinking) return;
    shrinking = saveButton.disabled = input.disabled = true;
    let failed = 0;
    for (const [i, file] of files.entries()) {
      $('#form-photo-state').textContent = `写真を準備しています… ${i + 1}/${files.length}`;
      let photo = null;
      try { photo = await shrinkPhoto(file); } catch { failed++; }
      if (screen !== screenNo) return;
      if (photo) picked.push({...photo, url: imageUrl(photo.thumb)});
      show();
    }
    shrinking = saveButton.disabled = input.disabled = false;
    input.value = '';
    show(failed);
  };
  return {picked, busy: () => shrinking, canLeave: () => !(picked.length || shrinking) || confirm('選んだ写真を保存せずに戻りますか？')};
}
async function visitForPhotos(changes, shopId, visitDate, itemId = null) {
  if (!visitDate) throw Error('写真の日付を入れてください');
  const visits = state.visits.filter(v => v.shopId === shopId && v.visitDate === visitDate);
  const found = visits.find(v => itemId && state.visitItems.some(x => x.visitId === v.id && x.itemId === itemId)) || visits[0];
  if (found) return found;
  const visit = {shopId, visitDate, rating: null, impression: '', ...await meta()};
  check('visits', visit);
  changes.push({table: 'visits', row: visit});
  return visit;
}
const isShopPhoto = (photo, shopId) => !photo.itemId && state.visits.some(v => v.id === photo.visitId && v.shopId === shopId);

// ---------- 店 ----------
function similarName(a, b) {
  a = normalizeSearch(a); b = normalizeSearch(b);
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4) return false;
  if (a.includes(b) || b.includes(a)) return true;
  let prev = Array.from({length: b.length + 1}, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length] <= Math.max(1, Math.floor(Math.min(a.length, b.length) * .2));
}
// レシートの文字を貼ると、店名・住所・電話番号に分けて入れる。写真も、貼った文字も保存しない
function receiptField() {
  return `<details class="card receipt"><summary>レシートから入れる</summary>
    <p class="hint">カメラアプリでレシートを映し、文字のマークを押します。文字を長押しして「すべてを選択」→「コピー」。ここに戻って「貼り付ける」を押します。シャッターは押さなくて大丈夫です。</p>
    <button type="button" class="secondary" id="receipt-paste">貼り付ける</button>
    <textarea id="receipt-text" aria-label="レシートの文字" placeholder="ここに文字を貼ってもかまいません"></textarea>
    <p id="receipt-result" class="hint" role="status"></p><div id="receipt-names" class="actions"></div><div id="receipt-items"></div></details>`;
}
function bindReceipt(form) {
  const box = $('#receipt-text'), auto = {};
  const put = (key, value) => {            // 自分で書いた文字は上書きしない
    const field = form.elements[key];
    if (!value || (field.value.trim() && field.value !== auto[key])) return false;
    field.value = auto[key] = value;
    return true;
  };
  const fill = () => {
    const r = readReceipt(box.value);
    const done = [put('name', r.names[0]) && '店名', put('address', r.address) && '住所', put('phone', r.phone) && '電話番号'].filter(Boolean);
    $('#receipt-result').textContent = !box.value.trim() ? '' : done.length ? `${done.join('・')}を入れました。下の欄で、違うところを直してください。` : '入れられる文字が見つかりませんでした。';
    $('#receipt-names').innerHTML = r.names.length > 1 ? '<span class="hint">店名はどれですか？</span>' + r.names.map((n, i) => `<button type="button" class="secondary" data-name="${i}">${safeText(n)}</button>`).join('') : '';
    $('#receipt-names').querySelectorAll('[data-name]').forEach(b => { b.onclick = () => { form.elements.name.value = auto.name = r.names[b.dataset.name]; say(`店名を「${auto.name}」にしました`); }; });
  };
  bindPaste(box, fill);
}
function bindPaste(box, fill) {
  box.addEventListener('input', fill);
  $('#receipt-paste').onclick = async () => {
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch { return say('貼り付けられませんでした。下の欄を長押しして「ペースト」を押してください'); }
    if (!box.isConnected) return;
    if (!text.trim()) return say('コピーした文字がありません');
    box.value = text;
    fill();
  };
}
function shopForm(existing) {
  frame(existing ? '店を修正' : '新しい店を登録', `<form id="shop-form" class="stack">
    ${existing ? '' : receiptField()}
    <label>店名 *<input name="name" required value="${safeText(existing?.name)}"></label>
    <label>よみ<input name="reading" value="${safeText(existing?.reading)}"></label>
    <label>住所<input name="address" value="${safeText(existing?.address)}"></label>
    <label>電話番号<input name="phone" inputmode="tel" value="${safeText(existing?.phone)}"></label>
    <label>メモ<textarea name="memo">${safeText(existing?.memo)}</textarea></label>
    <label class="check"><input name="isClosed" type="checkbox" ${existing?.isClosed ? 'checked' : ''}> 閉店した</label>
    ${photoField('お店の外観などの写真を撮る・選ぶ（複数可）', '写真を撮った日')}
    <div id="duplicates"></div>
    <div class="actions"><button>保存</button><button type="button" class="secondary" id="cancel">戻る</button>
    ${deletable(existing) ? '<button type="button" class="secondary" id="delete">端末から削除</button>' : ''}</div></form>`);
  let confirmed = false;
  const form = $('#shop-form'), saveButton = form.querySelector('.actions button:not([type=button])');
  const photos = bindPhotoField(form, existing ? state.photos.filter(p => isShopPhoto(p, existing.id)) : []);
  if (!existing) bindReceipt(form);
  // カメラで読み取ると「電話：」「住所：」なども一緒に入るので、欄を離れるときに取る
  form.elements.phone.addEventListener('change', e => { const n = /[^\d\s()+-]/.test(e.target.value) && findPhone(e.target.value); if (n) e.target.value = n; });
  form.elements.address.addEventListener('change', e => { e.target.value = cleanAddress(e.target.value); });
  $('#cancel').onclick = () => { if (photos.canLeave()) existing ? detail(existing.id) : search(); };
  $('#delete')?.addEventListener('click', async () => {
    if (state.items.some(i => i.shopId === existing.id) || state.visits.some(v => v.shopId === existing.id)) return say('この店には商品か訪問の記録があるため、削除できません');
    if (!confirm(`「${existing.name}」を端末から削除しますか？`)) return;
    await DB.deleteRecord('shops', existing);
    await search();
    say('削除しました');
  });
  onSubmit(form, async () => {
    if (photos.busy()) return say('写真の準備が終わるまでお待ちください');
    const f = new FormData($('#shop-form')), text = key => String(f.get(key) || '').trim();
    const values = {name: text('name'), reading: text('reading'), address: text('address'), phone: text('phone'), memo: text('memo'), isClosed: f.has('isClosed') ? 1 : 0};
    if (!values.name) throw Error('店名を入れてください');
    if (!existing && !confirmed) {
      const phone = digits(values.phone);
      const duplicates = state.shops.filter(s => similarName(s.name, values.name) || (phone && digits(s.phone) === phone));
      if (duplicates.length) {
        $('#duplicates').innerHTML = `<div class="warning"><b>登録済みではありませんか？</b><div class="actions">${duplicates.map(s =>
          `<button type="button" class="secondary" data-open="${s.id}">${safeText(s.name)}を開く</button>`).join('')}<button type="button" id="continue">そのまま登録</button></div></div>`;
        $('#duplicates').querySelectorAll('[data-open]').forEach(b => { b.onclick = () => { if (photos.canLeave()) detail(b.dataset.open); }; });
        $('#continue').onclick = () => { confirmed = true; $('#shop-form').requestSubmit(); };
        $('#duplicates').scrollIntoView({block: 'center'});
        return;
      }
    }
    const changes = [];
    let shopId = existing?.id;
    if (!existing || !same(existing, values, Object.keys(values))) {
      const row = {...values, ...await meta(existing)};
      check('shops', row);
      changes.push({table: 'shops', row});
      shopId = row.id;
    }
    if (photos.picked.length) {
      const visit = await visitForPhotos(changes, shopId, f.get('visitDate'));
      for (const p of photos.picked) changes.push({table: 'photos', row: photoRow(p, visit.id, null)});
    }
    if (!changes.length) return detail(shopId);
    saveButton.disabled = true;
    try { await DB.applyBatch(changes); } finally { saveButton.disabled = false; }
    await showSaved(shopId, '保存しました');
  });
}

// ---------- 商品 ----------
function itemForm(shopId, existing) {
  frame(existing ? '商品を修正' : '商品を追加', `<form id="item-form" class="stack">
    ${existing ? '' : '<div class="card"><button type="button" class="secondary" id="item-receipt">レシートから入れる</button><p class="hint">訪問の画面に移ります。買った商品を、まとめて入れられます。</p></div>'}
    <label>商品名 *<input name="name" required value="${safeText(existing?.name)}"></label>
    <label>現在の値段（円）<input name="price" inputmode="numeric" value="${safeText(existing?.price)}"></label>
    <label>メモ<textarea name="memo">${safeText(existing?.memo)}</textarea></label>
    ${photoField('この商品の写真を撮る・選ぶ（複数可）', 'この写真の商品を買った日')}
    <div class="actions"><button>保存</button><button type="button" class="secondary" id="cancel">戻る</button>
    ${deletable(existing) ? '<button type="button" class="secondary" id="delete">端末から削除</button>' : ''}</div></form>`);
  const form = $('#item-form'), saveButton = form.querySelector('.actions button:not([type=button])');
  const photos = bindPhotoField(form, existing ? state.photos.filter(p => p.itemId === existing.id) : []);
  $('#cancel').onclick = () => { if (photos.canLeave()) detail(shopId); };
  $('#item-receipt')?.addEventListener('click', () => {
    const written = ['name', 'price', 'memo'].some(k => form.elements[k].value.trim());
    if (written && !confirm('ここに書いた内容は保存されません。訪問の画面に移りますか？')) return;
    if (photos.canLeave()) openVisit(shopId, null, null, true);
  });
  $('#delete')?.addEventListener('click', async () => {
    if (state.visitItems.some(x => x.itemId === existing.id) || state.photos.some(x => x.itemId === existing.id)) return say('この商品は訪問の記録で使っているため、削除できません');
    if (!confirm(`「${existing.name}」を端末から削除しますか？`)) return;
    await DB.deleteRecord('items', existing);
    await showSaved(shopId, '削除しました');
  });
  onSubmit(form, async () => {
    if (photos.busy()) return say('写真の準備が終わるまでお待ちください');
    const f = new FormData(form), name = String(f.get('name')).trim(), changes = [];
    if (!name) throw Error('商品名を入れてください');
    const values = {name, price: parsePrice(f.get('price'), name), memo: String(f.get('memo')).trim()};
    let itemId = existing?.id;
    if (!existing || !same(existing, values, Object.keys(values))) {
      const row = {...values, shopId, ...await meta(existing)};
      check('items', row);
      changes.push({table: 'items', row});
      itemId = row.id;
    }
    if (photos.picked.length) {
      const visit = await visitForPhotos(changes, shopId, f.get('visitDate'), itemId);
      if (!state.visitItems.some(x => x.visitId === visit.id && x.itemId === itemId)) {
        const {createdAt, ...info} = await meta();
        const link = {visitId: visit.id, itemId, price: values.price, rating: null, comment: '', ...info};
        check('visitItems', link);
        changes.push({table: 'visitItems', row: link});
      }
      for (const p of photos.picked) changes.push({table: 'photos', row: photoRow(p, visit.id, itemId)});
    }
    if (!changes.length) return detail(shopId);
    saveButton.disabled = true;
    try { await DB.applyBatch(changes); } finally { saveButton.disabled = false; }
    await showSaved(shopId, '保存しました');
  });
}
function photoRow(p, visitId, itemId) {
  const id = uuid(), row = {id, visitId, itemId, fileName: `${id}.jpg`, width: p.width, height: p.height, createdAt: iso(),
    pending: true, everShared: false, localNew: true, thumb: p.thumb, fullImage: p.fullImage};
  check('photos', row);
  return row;
}

// ---------- 訪問 ----------
// 書きかけがあれば、上書きする前に必ず続けるか捨てるかを選んでもらう
function showDraftChoice(box, draft, afterDiscard) {
  const shop = state.shops.find(s => s.id === draft.shopId);
  box.innerHTML = `<div class="warning"><b>書きかけの訪問があります</b><p>${safeText(shop?.name || '（店が見つかりません）')}　${safeText(draft.visitDate)}</p>
    <div class="actions">${shop ? '<button id="draft-continue">続ける</button>' : ''}<button id="draft-discard" class="secondary">捨てる</button></div></div>`;
  $('#draft-continue')?.addEventListener('click', () => resumeDraft(draft));
  $('#draft-discard').onclick = async () => {
    if (!confirm('書きかけの訪問を捨てますか？')) return;
    await DB.clearDraft();
    afterDiscard();
  };
}
async function openVisit(shopId, visitId = null, brokenPhotoId = null, fromReceipt = false) {
  const draft = await DB.loadDraft();
  const open = () => {
    visitForm(shopId, state.visits.find(v => v.id === visitId) || null, null, brokenPhotoId);
    if (fromReceipt) { $('.receipt').open = true; $('.receipt').scrollIntoView({block: 'start'}); }
  };
  if (!draft) return open();
  frame('書きかけの訪問', '<div id="draft-box"></div><button class="secondary" id="back">店へ戻る</button>');
  $('#back').onclick = () => detail(shopId);
  showDraftChoice($('#draft-box'), draft, open);
}
function resumeDraft(draft) {
  const visit = draft.visitId ? state.visits.find(v => v.id === draft.visitId) : null;
  if (draft.visitId && !visit) {
    const purchases = draft.purchases.map(p => ({...p, id: ''}));
    visitForm(draft.shopId, null, {...draft, visitId: null, purchases});
    return say('修正していた訪問が見つからないため、新しい訪問として開きました');
  }
  visitForm(draft.shopId, visit, draft);
}
async function shrinkPhoto(file) {
  const bitmap = await createImageBitmap(file);
  const jpeg = async max => {
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height)), canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .85));
    const size = {width: canvas.width, height: canvas.height};
    canvas.width = canvas.height = 0;     // iPhoneのメモリーを早めに空ける
    if (!blob || blob.type !== 'image/jpeg') throw Error('JPEGに変換できません');
    return {bytes: await blob.arrayBuffer(), ...size};
  };
  try {
    const full = await jpeg(1600), thumb = await jpeg(320);
    return {fullImage: full.bytes, thumb: thumb.bytes, width: full.width, height: full.height};
  } finally { bitmap.close(); }
}
function visitForm(shopId, editing = null, draft = null, brokenPhotoId = null) {
  const items = state.items.filter(i => i.shopId === shopId);
  const oldLinks = editing ? state.visitItems.filter(x => x.visitId === editing.id) : [];
  const start = draft || {visitDate: editing?.visitDate || localDate(), rating: editing?.rating, impression: editing?.impression, purchases: oldLinks, photos: []};
  const picked = (start.photos || []).map(p => ({...p})), urls = new Map();
  const pickedUrl = p => urls.get(p.thumb) || urls.set(p.thumb, imageUrl(p.thumb)).get(p.thumb);
  let touched = !!draft, closed = false, shrinking = false, saving = false;
  const screen = frame(editing ? '訪問を修正' : '訪問を記録', `<p>${safeText(state.shops.find(s => s.id === shopId)?.name)}</p><form id="visit-form" class="stack">
    <label>日付 *<input name="visitDate" type="date" required value="${safeText(start.visitDate)}"></label>
    <label>評価<select name="rating">${ratingOptions(start.rating, '選ばない')}</select></label>
    <label>感想<textarea name="impression">${safeText(start.impression)}</textarea></label>
    <h2>買った商品</h2>${receiptField()}<div id="purchases"></div><button type="button" class="secondary" id="add-purchase">買った商品を追加</button>
    <h2>お店や全体の写真</h2><div id="visit-photos"><div class="row saved-photos"></div><div class="row photo-previews"></div>
    <label>写真を撮る・選ぶ（複数可）<input name="photos" type="file" accept="image/*" multiple></label><div id="photo-state" class="hint photo-state"></div></div>
    <div id="leave"></div>
    <div class="actions"><button>保存</button><button type="button" class="secondary" id="cancel">戻る</button>
    ${deletable(editing) ? '<button type="button" class="secondary" id="delete-visit">訪問を削除</button>' : ''}</div></form>`);
  const form = $('#visit-form'), box = $('#purchases'), saveButton = form.querySelector('.actions button:not([type=button])');
  const field = name => form.elements.namedItem(name);
  const onScreen = () => screen === screenNo;
  const readPurchases = () => [...box.querySelectorAll('.purchase')].map(node => ({id: node.dataset.id || '', key: node.dataset.key, itemId: node.querySelector('.p-item').value,
    newName: node.querySelector('.p-new').value, price: node.querySelector('.p-price').value, rating: node.querySelector('.p-rating').value, comment: node.querySelector('.p-comment').value}));
  const keepDraft = () => {
    if (closed || !onScreen()) return Promise.resolve();
    touched = true;
    return DB.saveDraft({shopId, visitId: editing?.id || null, visitDate: field('visitDate').value, rating: field('rating').value,
      impression: field('impression').value, purchases: readPurchases(), photos: picked}).catch(err => say(`下書きを保存できません: ${err.message}`));
  };
  const leave = () => editing || state.shops.some(s => s.id === shopId) ? detail(shopId) : search();

  function addPurchase(p = {}) {
    const node = document.createElement('div'), link = oldLinks.find(x => x.id === p.id), itemId = items.some(i => i.id === p.itemId) ? p.itemId : '';
    node.className = 'card purchase';
    node.dataset.id = link ? link.id : '';
    node.dataset.key = p.key || uuid();
    node.innerHTML = `<label>商品<select class="p-item"><option value="">新しい商品</option>${items.map(i => `<option value="${i.id}" ${i.id === itemId ? 'selected' : ''}>${safeText(i.name)}</option>`).join('')}</select></label>
      <label class="new-product" ${itemId ? 'hidden' : ''}>新しい商品名<input class="p-new" value="${safeText(p.newName)}"></label>
      <div class="grid"><label>値段（円）<input class="p-price" inputmode="numeric" value="${safeText(p.price)}"></label><label>評価<select class="p-rating">${ratingOptions(p.rating, 'なし')}</select></label></div>
      <label>ひとこと<input class="p-comment" value="${safeText(p.comment)}"></label>
      <div class="row saved-photos"></div><div class="row photo-previews"></div>
      <label>この商品の写真<input class="p-photos" type="file" accept="image/*" multiple></label><div class="hint photo-state"></div>
      <button type="button" class="secondary remove">この商品を外す</button>`;
    const select = node.querySelector('.p-item');
    select.onchange = () => { node.querySelector('.new-product').hidden = !!select.value; };
    node.querySelector('.remove').onclick = () => {
      if (link && !deletable(link)) return say('送信したことがある商品は、PCで削除してください');
      const moved = picked.filter(x => x.key === node.dataset.key);
      moved.forEach(x => { x.key = ''; });
      node.remove();
      showPicked();
      showSavedPhotos();
      if (moved.length && !shrinking) { showCount(''); say('外した商品の写真は「お店や全体の写真」へ移しました'); }
      keepDraft();
    };
    node.querySelector('.p-photos').onchange = event => addPhotos(event.target, node.dataset.key);
    box.append(node);
  }
  // 写真は「訪問の写真」(key='') か「買った商品の写真」(key=その欄の番号) に分けて並べる
  const rows = () => [...box.querySelectorAll('.purchase')];
  const areaOf = key => key ? rows().find(node => node.dataset.key === key) : $('#visit-photos');
  function showPicked() {
    for (const area of [$('#visit-photos'), ...rows()]) {
      const key = area.dataset.key || '';
      area.querySelector('.photo-previews').innerHTML = picked.map((p, i) => (p.key || '') !== key ? '' :
        `<figure class="photo"><img class="thumb" data-photo-preview alt="選んだ写真" src="${pickedUrl(p)}"><button type="button" class="secondary" data-remove-photo="${i}">外す</button></figure>`).join('');
      area.querySelectorAll('[data-remove-photo]').forEach(b => {
        b.onclick = () => {
          if (saving) return;
          picked.splice(Number(b.dataset.removePhoto), 1);
          showPicked();
          if (!shrinking) showCount(key);
          keepDraft();
        };
      });
    }
  }
  function showCount(key, failed = 0) {
    const area = areaOf(key);
    if (area) area.querySelector('.photo-state').textContent = `${picked.filter(p => (p.key || '') === key).length}枚を選んでいます${failed ? `（${failed}枚は読み込めませんでした。選び直してください）` : ''}`;
  }
  function showSavedPhotos() {
    const photos = editing ? state.photos.filter(p => p.visitId === editing.id) : [], shown = new Set();
    const draw = (area, list) => {
      area.querySelector('.saved-photos').innerHTML = list.map(savedPhoto).join('');
      list.forEach(p => shown.add(p.id));
    };
    for (const node of rows()) {
      const link = oldLinks.find(x => x.id === node.dataset.id);
      draw(node, link ? photos.filter(p => p.itemId === link.itemId && !shown.has(p.id)) : []);
    }
    draw($('#visit-photos'), photos.filter(p => !shown.has(p.id)));
    $('#visit-photos .saved-photos').insertAdjacentHTML('beforeend', holdHint(photos));     // 説明は画面に1回だけ
    form.querySelectorAll('[data-saved]').forEach(b => {
      onHold(b, async () => {
        const photo = state.photos.find(p => p.id === b.dataset.saved);
        if (photo && await removePhoto(photo) && onScreen()) showSavedPhotos();
      });
    });
  }
  async function addPhotos(input, key) {
    const files = [...input.files], stateBox = areaOf(key).querySelector('.photo-state');
    if (!files.length || shrinking) return;
    const lock = on => { shrinking = saveButton.disabled = on; form.querySelectorAll('input[type=file]').forEach(x => { x.disabled = on; }); };
    lock(true);
    let failed = 0;
    for (const [i, file] of files.entries()) {
      if (closed || !onScreen()) return;
      stateBox.textContent = `写真を準備しています… ${i + 1}/${files.length}`;
      try {
        const photo = await shrinkPhoto(file);
        if (closed || !onScreen()) return;
        picked.push({...photo, key: areaOf(key) ? key : ''});     // 途中で商品の欄を外したら、訪問の写真にする
        showPicked();
        await keepDraft();
      } catch { failed++; }
    }
    if (!onScreen()) return;
    lock(false);
    input.value = '';
    showCount(areaOf(key) ? key : '', failed);
  }

  (start.purchases || []).forEach(addPurchase);
  for (const p of picked) if (p.key && !areaOf(p.key)) p.key = '';
  showPicked();
  showSavedPhotos();
  form.addEventListener('input', event => { if (event.target.type !== 'file') keepDraft(); });
  const addRow = p => { addPurchase(p); if (shrinking) box.lastElementChild.querySelector('.p-photos').disabled = true; };
  $('#add-purchase').onclick = () => addRow();
  // レシートの文字から商品を並べ、選んだものだけを「買った商品」へ入れる
  const receipt = $('#receipt-text'), list = $('#receipt-items');
  let autoDate = editing || draft ? null : start.visitDate;       // 日付は、自分で変えていないときだけ入れる
  const fillReceipt = () => {
    const r = readReceiptItems(receipt.value), dated = r.date && autoDate !== null && field('visitDate').value === autoDate;
    if (dated) field('visitDate').value = autoDate = r.date;
    const now = new Set(readPurchases().map(p => normalizeSearch(p.itemId ? items.find(i => i.id === p.itemId)?.name : p.newName)));
    $('#receipt-result').textContent = !receipt.value.trim() ? '' : (dated ? `日付を${r.date.replaceAll('-', '/')}にしました。` : '')
      + (!editing && r.date && state.visits.some(v => v.shopId === shopId && v.visitDate === r.date) ? 'この日の訪問は、もう記録があります。そこに足すときは、お店の画面の「訪問を修正」から入れてください。' : '')
      + (!r.items.length ? '商品が見つかりませんでした。' : '入れる商品にチェックを付けてください。' + (r.unsure ? '値段は上から順に組み合わせたので、レシートと見比べてください。' : ''));
    list.innerHTML = r.items.map((x, i) => {
      const entered = now.has(normalizeSearch(x.name)), notes = [x.count > 1 ? `${x.count}個（値段は1個分）` : '', entered ? 'もう下に入っています' : ''].filter(Boolean).join('・');
      return `<label class="check"><input type="checkbox" data-pick="${i}" ${x.pick && !entered ? 'checked' : ''}><span class="grow">${safeText(x.name)}　${x.price === null ? '値段なし' : `${x.price}円`}${notes ? `<span class="hint item-memo">${notes}</span>` : ''}</span></label>`;
    }).join('') + (r.items.length ? '<button type="button" id="receipt-add"></button>' : '');
    const add = $('#receipt-add'), chosen = () => [...list.querySelectorAll('[data-pick]:checked')].map(x => r.items[x.dataset.pick]);
    if (!add) return;
    const count = () => { const n = chosen().length; add.textContent = n ? `チェックした${n}つを入れる` : '入れる商品を選んでください'; add.disabled = !n; };
    list.querySelectorAll('[data-pick]').forEach(x => { x.onchange = count; });
    count();
    add.onclick = () => {
      const chosenItems = chosen();
      for (const x of chosenItems) {
        const known = items.find(i => normalizeSearch(i.name) === normalizeSearch(x.name));
        addRow({itemId: known?.id, newName: known ? '' : x.name, price: x.price});
      }
      receipt.value = list.innerHTML = '';
      $('#receipt-result').textContent = `${chosenItems.length}つを下に入れました。違うところは直してください。`;
      keepDraft();
    };
  };
  bindPaste(receipt, fillReceipt);
  field('photos').onchange = () => addPhotos(field('photos'), '');
  $('#cancel').onclick = () => {
    if (!touched) { closed = true; return leave(); }
    $('#leave').innerHTML = `<div class="warning"><b>書きかけの内容をどうしますか？</b><div class="actions"><button type="button" id="draft-keep">残して戻る</button><button type="button" id="draft-discard" class="secondary">捨てて戻る</button></div></div>`;
    $('#leave').scrollIntoView({block: 'center'});
    $('#draft-keep').onclick = async () => {
      if (shrinking) return say('写真の準備が終わるまでお待ちください');
      await keepDraft();
      closed = true;
      leave();
    };
    $('#draft-discard').onclick = async () => { closed = true; await DB.clearDraft(); leave(); };
  };
  $('#delete-visit')?.addEventListener('click', async () => {
    const photos = state.photos.filter(x => x.visitId === editing.id), links = state.visitItems.filter(x => x.visitId === editing.id);
    if ([...photos, ...links].some(x => !deletable(x))) return say('送信したことがある内容を含むため、PCで削除してください');
    if (!confirm('この訪問を、写真も含めて端末から削除しますか？')) return;
    closed = true;
    await DB.applyBatch([...links.map(x => ({table: 'visitItems', id: x.id, delete: true})), ...photos.map(x => ({table: 'photos', id: x.id, delete: true})), {table: 'visits', id: editing.id, delete: true}]);
    await DB.clearDraft();
    await showSaved(shopId, '削除しました');
  });

  onSubmit(form, async () => {
    if (shrinking) return say('写真の準備が終わるまでお待ちください');
    if (!field('visitDate').value) throw Error('日付を入れてください');
    saving = saveButton.disabled = true;
    try {
      const changes = [];
      const values = {visitDate: field('visitDate').value, rating: field('rating').value ? Number(field('rating').value) : null, impression: field('impression').value.trim()};
      const visit = {...values, shopId, ...await meta(editing)};
      check('visits', visit);
      if (!same(editing, values, Object.keys(values))) changes.push({table: 'visits', row: visit});
      const keptLinks = new Set(), added = new Map(), itemOfRow = new Map();
      for (const p of readPurchases()) {
        const link = oldLinks.find(x => x.id === p.id), name = p.newName.trim();
        if (link) keptLinks.add(link.id);
        if (!p.itemId && !name) {
          if (link || p.price.trim() || p.rating || p.comment.trim() || picked.some(x => x.key === p.key)) throw Error('買った商品の商品名を入れてください');
          continue;
        }
        const price = parsePrice(p.price, p.itemId ? items.find(i => i.id === p.itemId).name : name);
        let itemId = p.itemId;
        if (!itemId) {      // 同じ名前の商品があれば、それを使う
          itemId = items.find(i => normalizeSearch(i.name) === normalizeSearch(name))?.id || added.get(normalizeSearch(name));
          if (!itemId) {
            const item = {name, shopId, price, memo: '', ...await meta()};
            check('items', item);
            changes.push({table: 'items', row: item});
            added.set(normalizeSearch(name), itemId = item.id);
          }
        }
        itemOfRow.set(p.key, itemId);
        if (link && link.itemId !== itemId && !oldLinks.some(x => x !== link && x.itemId === link.itemId))    // 商品を選び直したら、まだ送っていない写真も付け替える
          for (const photo of state.photos.filter(x => x.visitId === visit.id && x.itemId === link.itemId && deletable(x))) changes.push({table: 'photos', row: {...photo, itemId}});
        const linkValues = {itemId, price, rating: p.rating ? Number(p.rating) : null, comment: p.comment.trim()};
        if (same(link, linkValues, Object.keys(linkValues))) continue;
        const {createdAt, ...info} = await meta(link);
        const row = {...linkValues, visitId: visit.id, ...info};
        check('visitItems', row);
        changes.push({table: 'visitItems', row});
      }
      for (const link of oldLinks) if (!keptLinks.has(link.id) && deletable(link)) changes.push({table: 'visitItems', id: link.id, delete: true});
      for (const p of picked) changes.push({table: 'photos', row: photoRow(p, visit.id, itemOfRow.get(p.key) || null)});
      if (changes.length) await DB.applyBatch(changes);
      closed = true;
      await DB.clearDraft();
      await showSaved(shopId, '保存しました', visit.id);
    } finally { saving = saveButton.disabled = false; }
  });
}

// ---------- 送信 ----------
async function transfer() {
  const screen = frame('送信と読み込み', `<h2>記録を送る</h2><div id="send-state" class="card">準備しています…</div>
    <p class="hint">「送る」を押し、次の画面で「NASへ送る」を選んでください。</p>
    <div class="actions"><button id="send" disabled>送る</button><button id="save-file" class="secondary" disabled>ファイルに保存（予備）</button></div><div id="send-check"></div>
    <h2>最新データを読み込む</h2><p>PCが作った sweets-export.zip を選んでください。</p>
    <label class="button secondary">ファイルを選ぶ<input id="import-file" type="file" accept=".zip,application/zip" hidden></label>
    <div id="import-state" class="hint"></div><button class="secondary top-gap" id="home">検索へ戻る</button>`);
  $('#home').onclick = search;
  $('#send').onclick = sendNext;
  $('#save-file').onclick = downloadNext;
  $('#import-file').onchange = async () => {
    const input = $('#import-file'), file = input.files[0];
    if (!file) return;
    input.disabled = true;
    try { await importZip(file, screen); } finally { input.disabled = false; input.value = ''; }
  };
  await prepareSend(screen);
}
async function prepareSend(screen) {
  prepared = []; part = 0; allSent = false;
  showSendButtons();
  let message, broken = null;
  try {
    await refresh();
    const files = await buildZips();
    if (files.length) {     // 「送る」を押したらすぐ共有できるように、印は先に付けておく
      await DB.markRecordsShared(Object.fromEntries(Object.entries(state).map(([table, rows]) => [table, rows.filter(r => r.pending).map(r => r.id)])));
      await refresh();
    }
    if (screen !== screenNo) return;
    prepared = files;
    const count = pendingCount();
    message = files.length ? `${count}件の記録を送る準備ができました。${files.length > 1 ? `写真が多いため、${files.length}回に分けて送ります。` : ''}` : '未確認の記録はありません。';
  } catch (err) { message = `送る準備ができません: ${err.message}`; broken = err.row ? err : null; }
  if (screen !== screenNo) return;
  $('#send-state').textContent = message;
  if (broken) {
    $('#send-state').insertAdjacentHTML('beforeend', '<div class="actions"><button id="fix-record">この記録を開く</button></div>');
    $('#fix-record').onclick = () => openBroken(broken);
  }
  showSendButtons();
}
function openBroken({table, row}) {
  if (table === 'shops') return shopForm(row);
  if (table === 'items') return itemForm(row.shopId, row);
  const visit = table === 'visits' ? row : state.visits.find(v => v.id === row.visitId);
  if (!visit) return say('訪問の記録が見つかりません');
  return openVisit(visit.shopId, visit.id, table === 'photos' ? row.id : null);
}
function showSendButtons() {
  if (!$('#send')) return;
  $('#send-check').innerHTML = '';
  const many = prepared.length > 1 ? `${part + 1}/${prepared.length}を` : '';
  $('#send').disabled = $('#save-file').disabled = !prepared.length;
  $('#send').textContent = `${allSent ? 'もう一度' : ''}${many}送る`;
  $('#save-file').textContent = `${many}ファイルに保存（予備）`;
}
function nextPart() {
  if (part + 1 < prepared.length) part++;
  else { part = 0; allSent = true; }
  showSendButtons();
}
async function buildZips() {
  const pending = Object.fromEntries(Object.entries(state).map(([table, rows]) => [table, rows.filter(r => r.pending)]));
  if (Object.values(pending).every(rows => !rows.length) && !removedPhotos.length) return [];
  for (const [table, rows] of Object.entries(pending)) for (const row of rows) check(table, row);
  for (const photo of pending.photos) {
    const b = photo.fullImage instanceof ArrayBuffer ? new Uint8Array(photo.fullImage) : [];
    if (b[0] !== 0xff || b[1] !== 0xd8 || b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9)
      throw Object.assign(Error(`${recordLabel('photos', photo)}が壊れています。開いて削除し、選び直してください`), {table: 'photos', row: photo});
  }
  const device = await DB.deviceId(), counter = Number(await DB.getMeta('zipCounter') || 0) + 1, now = new Date();
  await DB.setMeta('zipCounter', counter);
  const pad = (n, size = 2) => String(n).padStart(size, '0');
  const stamp = `${localDate(now).replaceAll('-', '')}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}${pad(now.getMilliseconds(), 3)}`;
  const files = [];
  // 文字の記録はどのZIPにも全件入れる。届く順番が入れ替わっても、PCで参照先が見つかるようにするため
  for (const [i, photos] of splitPhotos(pending.photos, 30).entries()) {
    const data = {appId: APP_ID, schemaVersion: SCHEMA_VERSION, deviceId: device, createdAt: iso()};
    for (const table of ['shops', 'items', 'visits', 'visitItems']) data[table] = pending[table].map(withoutLocal);
    data.photos = photos.map(withoutLocal);
    if (removedPhotos.length) data.deletePhotoIds = removedPhotos.map(p => p.id);
    validateData(data, 'send');
    const zip = await makeZip([['data.json', new TextEncoder().encode(JSON.stringify(data))], ...photos.map(p => [`photos/${p.id}.jpg`, new Uint8Array(p.fullImage)])]);
    files.push(new File([zip], `sweets-mobile-${device.slice(0, 8)}-${stamp}-${counter}-${i + 1}.zip`, {type: 'application/zip'}));
  }
  return files;
}
let sharing = false;
// iPhoneはショートカットで送れたときも「取り消し」を返すことがあるので、決めつけずに本人に聞く
function askSent(file) {
  if (!$('#send-check') || prepared[part] !== file) return;
  $('#send-check').innerHTML = `<div class="warning"><b>「ファイルをアップロードしました」と出ましたか？</b><div class="actions">
    <button id="sent-yes">出た</button><button id="sent-no" class="secondary">出ていない</button></div></div>`;
  $('#sent-yes').onclick = () => { nextPart(); say(allSent ? '送信は終わりです。PCに入ったかは、最新データを読み込むと確認できます' : '続けて、次の分を送ってください'); };
  $('#sent-no').onclick = () => { $('#send-check').innerHTML = ''; say('もう一度「送る」を押してください。二重に届いても問題ありません'); };
}
function sendNext() {
  const file = prepared[part];
  if (!file || sharing) return;
  if (!navigator.share || !navigator.canShare?.({files: [file]})) return say('この端末では共有メニューを使えません。「ファイルに保存」を使ってください');
  sharing = true;
  // 押した直後に呼ぶ（間が空くとSafariに拒否される）。title を付けるとZIPではなく文字ファイルが送られるので、files だけを渡す
  navigator.share({files: [file]}).then(() => {
    nextPart();
    say('送る操作が終わりました。PCに届いたかは、最新データを読み込むと確認できます');
  }, err => err.name === 'AbortError' ? askSent(file) : say(`送れませんでした: ${err.message}`)).finally(() => { sharing = false; });
}
function downloadNext() {
  const file = prepared[part];
  if (!file) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  nextPart();
}

// ---------- 読み込み ----------
async function importZip(file, screen) {
  const show = text => { if (screen === screenNo) $('#import-state').textContent = text; };
  show('ファイルを調べています…');
  try {
    const entries = await readZip(file), raw = entries.get('data.json');
    if (!raw) throw Error('PCが作った sweets-export.zip ではありません');
    let data;
    try { data = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(raw)); } catch { throw Error('ファイルの中身を読めません'); }
    validateData(data, 'export');
    const thumbs = new Map();
    for (const [name, bytes] of entries) {
      const id = /^thumbs\/([0-9a-f-]{36})\.jpg$/.exec(name)?.[1];
      if (id && bytes[0] === 0xff && bytes[1] === 0xd8) thumbs.set(id, bytes.slice().buffer);
    }
    // 読み取り・突き合わせ・書き込みを1つのトランザクションで行い、途中で保存された記録を消さない
    const result = await DB.readwriteSync((local, saved) => {
      if (saved.lastExportedAt && timeMs(data.exportedAt) < timeMs(saved.lastExportedAt)) throw Error('前回読み込んだデータより古いファイルです');
      const merged = mergeRecords(local, data, data.deletedIds, new Set(thumbs.keys()));
      for (const photo of merged.data.photos) {
        if (photo.removed || !thumbs.has(photo.id)) continue;
        photo.thumb = thumbs.get(photo.id);
        if (!photo.pending) delete photo.fullImage;      // PCに写真があると確かめられたので、大きい写真を消す
      }
      const pending = Object.values(merged.data).flat().filter(r => r.pending).length;
      return {data: merged.data, meta: {lastExportedAt: data.exportedAt}, value: {...merged.stats, pending}};
    });
    await refresh();
    show([`PCで確認できた ${result.confirmed}件、新しく受け取った ${result.received}件、まだ未確認 ${result.pending}件。`,
      result.deleted && `PCで消されたため端末からも消した ${result.deleted}件。`,
      result.keptLocal && `端末の内容を残した ${result.keptLocal}件。`,
      result.missingFromPc && `PCに見つからない（端末には残した） ${result.missingFromPc}件。`,
      result.missingThumb && `PCで写真を確認できないため、大きい写真を残した ${result.missingThumb}件。`].filter(Boolean).join(' '));
    if (screen === screenNo) await prepareSend(screen);
    say('最新データを読み込みました');
  } catch (err) { show(`読み込みませんでした: ${err.message}`); }
}

// ---------- 設定と起動 ----------
async function settings() {
  const device = await DB.deviceId(), estimate = await navigator.storage?.estimate?.(), persisted = await navigator.storage?.persisted?.();
  frame('設定', `<div class="card stack"><div>版番号: ${APP_VERSION}</div><div>端末ID: ${device.slice(0, 8)}</div>
    <div>使っている容量の目安: ${estimate ? `${Math.round((estimate.usage || 0) / 1048576)} MB` : '取得できません'}</div>
    <div>記録を消さない設定: ${persisted ? '許可されています' : '許可されていません'}</div><button id="back">検索へ戻る</button></div>`);
  $('#back').onclick = search;
}
async function startOffline() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.register('./sw.js', {updateViaCache: 'none'});
    const showUpdate = () => { $('#update').hidden = false; };
    if (registration.waiting && navigator.serviceWorker.controller) showUpdate();
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => { if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdate(); });
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) registration.update().catch(() => {}); });
    $('#update-now').onclick = () => {
      navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), {once: true});
      registration.waiting?.postMessage('SKIP_WAITING');
    };
  } catch { say('圏外で開くための準備ができませんでした。記録はこのまま使えます'); }
}
async function start() {
  try {
    await DB.deviceId();
    if (!matchMedia('(display-mode: standalone)').matches && !navigator.standalone)
      view.insertAdjacentHTML('beforebegin', '<div class="warning outside">ホーム画面に追加し、必ずそのアイコンから開いてください。ここで入れた記録は、アイコンから開いた画面には出ません。</div>');
    await search();
    $('#settings-open').onclick = settings;
  } catch (err) {
    frame('保存を開始できません', `<div class="warning">端末の保存領域を開けませんでした。記録は保存されていません。<br>${safeText(err.message)}</div>`);
    return;
  }
  try { await navigator.storage?.persist?.(); } catch { /* 許可されなくても使える */ }
  await startOffline();
}
start();
