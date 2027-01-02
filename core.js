/* Pure transfer and validation helpers for Sweets Shop Mobile. */
import {APP_VERSION} from './version.js';
export {APP_VERSION};
export const APP_ID='sweets-shop', SCHEMA_VERSION=1;
export const TABLES={shops:{required:['name','createdAt','updatedAt','updatedBy'],text:['name','reading','address','phone','memo','createdAt','updatedAt','updatedBy'],integer:['isClosed']},items:{required:['shopId','name','createdAt','updatedAt','updatedBy'],text:['shopId','name','memo','createdAt','updatedAt','updatedBy'],integer:['price']},visits:{required:['shopId','visitDate','createdAt','updatedAt','updatedBy'],text:['shopId','visitDate','impression','createdAt','updatedAt','updatedBy'],integer:['rating']},visitItems:{required:['visitId','itemId','updatedAt','updatedBy'],text:['visitId','itemId','comment','updatedAt','updatedBy'],integer:['price','rating']},photos:{required:['visitId','createdAt'],text:['visitId','itemId','fileName','createdAt'],integer:['width','height']}};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO_TIME=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;
export function localDate(d=new Date()){return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`}
export function timeMs(s){return Date.parse(String(s??'').replace(/(\.\d{3})\d+(?=Z|[+-]\d\d:?\d\d$)/,'$1'))}
export function safeText(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
export function normalizeSearch(s){return String(s??'').normalize('NFKC').toLowerCase().replace(/[\u30a1-\u30f6]/g,c=>String.fromCharCode(c.charCodeAt(0)-0x60)).replace(/\s+/g,'').replace(/[‐‑‒–—―-]/g,'')}
export function digits(s){return String(s??'').normalize('NFKC').replace(/\D/g,'')}
export function splitPhotos(photos,limit=30){if(!Number.isInteger(limit)||limit<1)throw Error('分割数が不正です');if(!photos.length)return [[]];const parts=[];for(let i=0;i<photos.length;i+=limit)parts.push(photos.slice(i,i+limit));return parts}
export function validateRow(table,row,{allowLegacyVisitItem=false}={}){const spec=TABLES[table], label=`${table}/${row?.id??'(IDなし)'}`;if(!spec||!row||typeof row!=='object')throw Error(`${label}: 記録形式が不正です`);if(!UUID.test(row.id??''))throw Error(`${label}.id: 小文字UUIDが必要です`);for(const k of spec.required)if(!(allowLegacyVisitItem&&table==='visitItems'&&(k==='updatedAt'||k==='updatedBy'))&&(row[k]===null||row[k]===undefined||String(row[k]).trim()===''))throw Error(`${label}.${k}: 必須です`);for(const k of spec.text){if(row[k]==null)continue;const v=String(row[k]);if(k.endsWith('At')&&(!ISO_TIME.test(v)||!Number.isFinite(timeMs(v))))throw Error(`${label}.${k}: ISO日時が必要です`);if(k==='visitDate'){const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(v);if(!m)throw Error(`${label}.${k}: yyyy-MM-dd が必要です`);const d=new Date(Number(m[1]),Number(m[2])-1,Number(m[3]));if(d.getFullYear()!==Number(m[1])||d.getMonth()!==Number(m[2])-1||d.getDate()!==Number(m[3]))throw Error(`${label}.${k}: yyyy-MM-dd が必要です`)}}for(const k of spec.integer){if(row[k]==null||(row[k]===''&&(k==='price'||k==='rating')))continue;if(!/^-?\d+$/.test(String(row[k])))throw Error(`${label}.${k}: 整数が必要です`);const n=Number(row[k]);if(!Number.isSafeInteger(n)||(['price','width','height'].includes(k)&&n<0)||(k==='rating'&&(n<1||n>5))||(k==='isClosed'&&![0,1].includes(n)))throw Error(`${label}.${k}: 値が範囲外です`)}return row}
export function validateData(data,mode='mobile'){if(!data||data.appId!==APP_ID||data.schemaVersion!==SCHEMA_VERSION)throw Error('アプリIDまたはスキーマ版が違います');const names=['shops','items','visits','visitItems','photos'];for(const n of names)if(!Array.isArray(data[n]))throw Error(`${n} がありません`);if(mode==='mobile'||mode==='send'){if(!UUID.test(data.deviceId??''))throw Error('deviceId が不正です');if(!ISO_TIME.test(data.createdAt??'')||!Number.isFinite(timeMs(data.createdAt)))throw Error('createdAt が不正です')}else{if(!ISO_TIME.test(data.exportedAt??'')||!Number.isFinite(timeMs(data.exportedAt)))throw Error('exportedAt が不正です');if(!Array.isArray(data.deletedIds)||!data.idMap||typeof data.idMap!=='object')throw Error('deletedIds または idMap がありません');for(const id of data.deletedIds)if(!UUID.test(id))throw Error('deletedIds に不正なIDがあります');if(Object.keys(data.idMap).length)throw Error('アプリの更新が必要です')}for(const n of names){const ids=new Set;for(const r of data[n]){validateRow(n,r,{allowLegacyVisitItem:mode==='export'});if(ids.has(r.id))throw Error(`${n}/${r.id}: IDが重複しています`);ids.add(r.id)}}const shops=new Set(data.shops.map(x=>x.id)),items=new Map(data.items.map(x=>[x.id,x])),visits=new Map(data.visits.map(x=>[x.id,x]));for(const x of data.items)if(!shops.has(x.shopId)&&mode==='mobile')throw Error(`items/${x.id}.shopId: 店がありません`);for(const x of data.visits)if(!shops.has(x.shopId)&&mode==='mobile')throw Error(`visits/${x.id}.shopId: 店がありません`);for(const x of data.visitItems){const v=visits.get(x.visitId),i=items.get(x.itemId);if(v&&i&&v.shopId!==i.shopId)throw Error(`visitItems/${x.id}: 訪問と商品が同じ店ではありません`);if(mode==='mobile'&&(!v||!i))throw Error(`visitItems/${x.id}: 訪問または商品がありません`)}return data}
function crc32(bytes){let c=~0;for(const b of bytes){c^=b;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0)}return (~c)>>>0}
export async function makeZip(entries){const enc=new TextEncoder(),chunks=[],central=[];let offset=0;for(const [name,value] of entries){const nb=enc.encode(name),data=value instanceof Uint8Array?value:new Uint8Array(value),crc=crc32(data),head=new Uint8Array(30+nb.length),v=new DataView(head.buffer);v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint32(14,crc,true);v.setUint32(18,data.length,true);v.setUint32(22,data.length,true);v.setUint16(26,nb.length,true);head.set(nb,30);chunks.push(head,data);const c=new Uint8Array(46+nb.length),d=new DataView(c.buffer);d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);d.setUint16(6,20,true);d.setUint32(16,crc,true);d.setUint32(20,data.length,true);d.setUint32(24,data.length,true);d.setUint16(28,nb.length,true);d.setUint32(42,offset,true);c.set(nb,46);central.push(c);offset+=head.length+data.length}const centralSize=central.reduce((s,x)=>s+x.length,0),end=new Uint8Array(22),v=new DataView(end.buffer);v.setUint32(0,0x06054b50,true);v.setUint16(8,entries.length,true);v.setUint16(10,entries.length,true);v.setUint32(12,centralSize,true);v.setUint32(16,offset,true);return new Blob([...chunks,...central,end],{type:'application/zip'})}
export async function readZip(file){const b=new Uint8Array(await file.arrayBuffer()),v=new DataView(b.buffer,b.byteOffset,b.byteLength),dec=new TextDecoder();let eocd=-1;for(let p=b.length-22;p>=Math.max(0,b.length-65558);p--)if(v.getUint32(p,true)===0x06054b50){eocd=p;break}if(eocd<0)throw Error('ZIPの中央ディレクトリーがありません');const count=v.getUint16(eocd+10,true),start=v.getUint32(eocd+16,true),out=new Map;let p=start;for(let n=0;n<count;n++){if(v.getUint32(p,true)!==0x02014b50)throw Error('ZIP中央ディレクトリーが壊れています');const method=v.getUint16(p+10,true),crc=v.getUint32(p+16,true),size=v.getUint32(p+24,true),nl=v.getUint16(p+28,true),el=v.getUint16(p+30,true),cl=v.getUint16(p+32,true),local=v.getUint32(p+42,true),name=dec.decode(b.subarray(p+46,p+46+nl));if(v.getUint32(local,true)!==0x04034b50)throw Error(`${name}: ZIPエントリーが壊れています`);const lnl=v.getUint16(local+26,true),lel=v.getUint16(local+28,true),localName=dec.decode(b.subarray(local+30,local+30+lnl));if(localName!==name||v.getUint16(local+8,true)!==method)throw Error(`${name}: ZIPヘッダーが一致しません`);const begin=local+30+lnl+lel,compSize=v.getUint32(p+20,true);let bytes=b.slice(begin,begin+compSize);if(method===8){if(!('DecompressionStream'in self))throw Error('この端末はZIPのdeflate展開に対応していません');try{bytes=new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer())}catch{throw Error('ZIPのdeflate展開に失敗しました')}}else if(method!==0)throw Error('未対応のZIP圧縮方式です');if(bytes.length!==size||crc32(bytes)!==crc)throw Error(`${name}: サイズまたはCRCが一致しません`);out.set(name,bytes);p+=46+nl+el+cl}return out}
export function mergeRecords(local,incoming,deletedIds,thumbIds){const deleted=new Set(deletedIds),result=structuredClone(local),stats={confirmed:0,received:0,deleted:0,keptLocal:0,missingFromPc:0,missingThumb:0};const by=new Map;for(const n of ['shops','items','visits','visitItems','photos'])by.set(n,new Map((result[n]||[]).map(x=>[x.id,x])));const inRows=new Map;for(const n of by.keys())inRows.set(n,new Map(incoming[n].map(x=>[x.id,x])));const needed=(table,id,seen=new Set)=>{const key=table+':'+id;if(seen.has(key))return false;seen.add(key);const isNeeded=(child,childTable)=>(child.pending&&!child.removed&&!deleted.has(child.id))||needed(childTable,child.id,seen);if(table==='shops')return result.items.some(x=>x.shopId===id&&isNeeded(x,'items'))||result.visits.some(x=>x.shopId===id&&isNeeded(x,'visits'));if(table==='items')return result.visitItems.some(x=>x.itemId===id&&isNeeded(x,'visitItems'))||result.photos.some(x=>x.itemId===id&&isNeeded(x,'photos'));if(table==='visits')return result.visitItems.some(x=>x.visitId===id&&isNeeded(x,'visitItems'))||result.photos.some(x=>x.visitId===id&&isNeeded(x,'photos'));return false};for(const n of ['shops','items','visits','visitItems','photos']){for(const [id,old] of by.get(n)){if(old.removed){if(deleted.has(id)){by.get(n).delete(id);stats.confirmed++}continue}if(deleted.has(id)){if(needed(n,id)){stats.keptLocal++;continue}by.get(n).delete(id);stats.deleted++;continue}const fresh=inRows.get(n).get(id);if(!fresh){if(old.pending)continue;stats.missingFromPc++;continue}if(n==='photos'){if(thumbIds.has(id)){by.get(n).set(id,{...old,...fresh,pending:false,everShared:old.everShared,localNew:old.localNew});if(old.pending)stats.confirmed++}else{stats.missingThumb++;by.get(n).set(id,{...old,...fresh,pending:false,everShared:old.everShared,localNew:old.localNew})}continue}if(!old.pending){by.get(n).set(id,{...fresh,pending:false,everShared:old.everShared,localNew:old.localNew});continue}const a=timeMs(old.updatedAt??'1900-01-01'),b=timeMs(fresh.updatedAt??'1900-01-01');if(b>=a){by.get(n).set(id,{...fresh,pending:false,everShared:old.everShared,localNew:old.localNew});stats.confirmed++}else stats.keptLocal++}for(const [id,fresh] of inRows.get(n)){if(!by.get(n).has(id)){by.get(n).set(id,{...fresh,pending:false,everShared:false,localNew:false});stats.received++}}}for(const n of by.keys())result[n]=[...by.get(n).values()];return {data:result,stats}}
// ---------- レシートの文字を、電話番号・住所・店名の候補に分ける（だいたいでよい。最後は人が直す） ----------
const PREF='北海道|東京都|京都府|大阪府|(?:青森|岩手|宮城|秋田|山形|福島|茨城|栃木|群馬|埼玉|千葉|神奈川|新潟|富山|石川|福井|山梨|長野|岐阜|静岡|愛知|三重|滋賀|兵庫|奈良|和歌山|鳥取|島根|岡山|広島|山口|徳島|香川|愛媛|高知|福岡|佐賀|長崎|熊本|大分|宮崎|鹿児島|沖縄)県';
const PHONE=/(?<![\dT-])(?:\(0\d{1,4}\)|0\d{1,4})[-(). ]{0,2}\d{1,4}[-(). ]{0,2}\d{3,4}(?![\d-])/g;
const plain=s=>s.normalize('NFKC').replace(/(?<=\d) ?[‐-―−ーｰ─] ?(?=\d)/g,'-').trim();
export function findPhone(text){
  for(const line of String(text??'').split(/\n/).map(plain)){
    for(const m of line.matchAll(PHONE)){
      const n=m[0].replace(/\D/g,'');
      if(n.length<10||n.length>11||/FAX|ファックス|F:?\s*$/i.test(line.slice(0,m.index).slice(-8)))continue;
      if(/^\d+$/.test(m[0])&&!/TEL|電話|☎|℡/i.test(line)&&line!==m[0])continue;   // 区切りのない数字は、伝票番号などかもしれない
      return m[0].replace(/^\((\d+)\)\s*/,'$1-').replace(/[(). ]+/g,'-');
    }
  }
  return '';
}
export function cleanAddress(text){return String(text??'').replace(/^\s*(?:(?:住\s*所|所在地)\s*[:：]?\s*)?(?:〒?\s*[\d０-９]{3}[-‐-―−ー－][\d０-９]{4}(?![\d０-９])\s*)?/,'').trim()}
export function readReceipt(text){
  const lines=String(text??'').replace(/\r\n?/g,'\n')
    .replace(new RegExp(`(?<=[^\\n\\s:：\\d０-９])[ \\u3000]*(?=(?:${PREF}))`,'g'),'\n').replace(/[ \u3000]*(?=〒|TEL|ＴＥＬ|℡|☎|電話(?!番)|FAX|ＦＡＸ)/gi,'\n')
    .split('\n').map(x=>x.trim()).filter(Boolean);
  const phone=findPhone(lines.join('\n')), hasPhone=l=>[...plain(l).matchAll(PHONE)].some(m=>m[0].replace(/\D/g,'').length>=10);
  const money=/[¥\\円]|\d点|\d[個コ]/, prefStart=new RegExp(`^(?:${PREF})`), town=/^[\p{Script=Han}ぁ-んァ-ヶー々]{1,8}?[市郡区町村]/u;
  const addressAt=test=>lines.findIndex(l=>{const a=plain(cleanAddress(l));return !money.test(a)&&!hasPhone(l)&&test.test(a)});
  let at=addressAt(prefStart), used=new Set(), address='';
  if(at<0)at=lines.findIndex((l,i)=>{const a=plain(cleanAddress(l));return !money.test(a)&&!hasPhone(l)&&town.test(a)&&(/\d/.test(a)||/^\d+[-丁番]/.test(plain(lines[i+1]??'')))});
  if(at>=0){
    address=cleanAddress(lines[at]); used.add(at);
    const next=lines[at+1];                       // 番地が次の行に分かれているとき
    if(!/[\d０-９]/.test(address)&&next&&/\d/.test(plain(next))&&!hasPhone(next)&&!money.test(plain(next))&&!/\d{4}[年/]/.test(plain(next))){address+=next;used.add(at+1)}
  }
  const phoneAt=lines.findIndex(hasPhone), end=Math.max(at,phoneAt);
  const noise=/〒|TEL|FAX|℡|☎|電話|領\s*収|レシート|明細|登録番号|T\d{8,}|https?:|www\.|@|合計|小計|税|お?釣|預|現金|カード|クレジット|PayPay|担当|責\s*No|レジ|伝票|営業|定休|ありがとう|有難う|毎度|いらっしゃい|お買|上げ|お越し|お待ち|またの|\d{4}[年/.-]\s*\d|\d{1,2}:\d\d|^No\b/i;
  const names=l=>l.filter((x,i,a)=>{const p=plain(x);return !noise.test(p)&&!money.test(p)&&!hasPhone(x)&&p.length>=2&&p.length<=40&&/[\p{L}]/u.test(p)&&(p.match(/\d/g)||[]).length<p.length/2&&a.indexOf(x)===i});
  const free=(from,to)=>names(lines.slice(from,to).filter((_,i)=>!used.has(i+from)));
  let found=end>=0?free(0,end+1):free(0); if(!found.length)found=free(0).slice(0,4);
  const company=/(?:株式|有限|合同)会社|\((?:株|有|同)\)/;
  return {phone,address,names:[...found.filter(x=>!company.test(plain(x))),...found.filter(x=>company.test(plain(x)))].slice(0,5)};
}
// ---------- レシートの文字から、買った日と商品（名前・1個の値段・個数）を取り出す ----------
const SUM=/計|税|釣|預/, NOT_ITEM=/計|税|釣|預|現金|カード|クレジット|pay\b|QR|決済|電子マネー|残高|承認|ポイント|会員|対象|値引|割引|領\s*収|レシート|明細|番号|№|\bNo\b|取引|担当|責|レジ(?!袋)|伝票|営業|定休|電話|TEL|FAX|℡|☎|〒|https?:|www\.|ありがとう|有難う|毎度|いらっしゃい|お買|買上|利用|お越し|お待ち|またの|期限|\d{4}[年/.-]\s*\d|\d{1,2}:\d\d/i;
const ADDRESS=new RegExp(`^(?:${PREF})|^[\\p{Script=Han}ぁ-んァ-ヶー々]{1,8}?[市郡区町村].*(?:\\d-\\d|丁目|番地|\\d番)`,'u');
const PRICE=/(-\s*)?(@\s*)?(?:(?:[¥\\]|(?<![A-Za-z])Y(?=\s?\d))\s*(-?\d{1,3}(?:[,.]\s?\d{3})+|-?\d+)|(?<![\d,.])(\d{1,3}(?:,\d{3})+|\d+)\s*円|(?<=^|[\s@*※])(\d{1,3}(?:,\d{3})+|\d{2,6})(?=\s*(?:[*※軽内外]|$)|\s+(?:[x×]|\d{1,3}\s*[点個コ])))/gi;
const COUNT=/(?<=^|\s|円|[\d)]\s*(?=[x×]))(?:[x×]\s*(\d{1,3})(?!\d)|(\d{1,3})\s*(?:[点個コケ](?![入\p{L}])|[x×](?=\s|$)))/giu;
function receiptLine(line){
  const values=[]; let count=0, unit=false;
  let rest=line.replace(PRICE,(all,minus,at,a,b,c,pos)=>{
    const n=Number(String(a??b??c).replace(/[,.\s]/g,''));
    if(minus||n<0)return ' ';
    values.push(n); if(at||/^\s*[x×]/i.test(line.slice(pos+all.length)))unit=true;
    return ' ';
  });
  rest=rest.replace(COUNT,(_,a,b)=>{count=Number(a||b);return ' '});
  const name=rest.replace(/^[\s*※◎●○■□・#.]+/,'').replace(/^(?:[内外軽]\s+|\(?\d{3,}\)?\s*)/,'').replace(/[\s*※@¥\\.…-]+(?:[内外軽])?$/,'').trim();
  return {name:/\p{L}/u.test(name)&&name.length>1&&name.length<=60?name:'',values,count,unit};
}
export function readReceiptItems(text){
  const lines=String(text??'').split(/\r\n?|\n/).map(x=>plain(x).replace(/\((?:税込|税抜|税別|内税|外税|軽減?|\d+%|\s)+\)/g,' ').trim()).filter(Boolean);
  const d=/(20\d\d)\s*[年/.-]\s*(\d{1,2})\s*[月/.-]\s*(\d{1,2})/.exec(lines.join('\n'));
  let date=d?`${d[1]}-${d[2].padStart(2,'0')}-${d[3].padStart(2,'0')}`:'';
  if(date){const t=new Date(+d[1],d[2]-1,+d[3]);if(localDate(t)!==date)date=''}
  const skip=l=>NOT_ITEM.test(l)||ADDRESS.test(l);
  // 店名や住所の部分は読まない。商品は、値段や小計が初めて出る所より前の、最後の見出しの次から始まる
  let top=lines.findIndex(l=>SUM.test(l)||(!skip(l)&&receiptLine(l).values.length)); if(top<0)top=lines.length;
  let start=0; for(let i=0;i<top;i++)if(skip(lines[i]))start=i+1;
  const found=[], loose=[]; let cur=null, ended=false;
  for(const line of lines.slice(start)){
    if(skip(line)){
      if(SUM.test(line)){if(found.some(x=>x.rows.some(r=>r.values.length)))break;ended=true}
      cur=null; continue;
    }
    const row=receiptLine(line);
    if(row.name){cur=null;if(!ended)found.push(cur={name:row.name,rows:[row]})}
    else if(row.values.length||row.count)(cur?cur.rows:loose).push(row);
  }
  // 商品名だけ、値段だけが、別々にまとまって並ぶとき（縦の列ごとに読まれたとき）は、上から順に組み合わせる
  const has=x=>x.rows.some(r=>r.values.length), n=found.length, last=found[n-1];
  let unsure=false;
  const pair=rows=>{found.forEach((x,i)=>{x.rows=[rows[i]]});unsure=true};
  if(n>1&&!found.slice(0,-1).some(has)&&!last.rows[0].values.length){
    const rows=last.rows.slice(1);
    if(rows.length>=n&&rows.slice(0,n).every(r=>r.values.length))pair(rows);
  }
  if(n&&!found.some(has)){const rows=loose.filter(r=>r.values.length);if(rows.length>=n)pair(rows)}
  const items=[];
  for(const x of found){
    const values=x.rows.flatMap(r=>r.values), count=x.rows.reduce((c,r)=>c||r.count,0)||1;
    let price=values.length?values[0]:null;
    if(values.length===1&&count>1&&!x.rows.some(r=>r.unit)&&price%count===0)price/=count;   // 「2点 ¥960」は合計なので、1個の値段にする
    const same=items.find(i=>normalizeSearch(i.name)===normalizeSearch(x.name)&&i.price===price);
    if(same)same.count+=count; else items.push({name:x.name,price,count,pick:price!==null&&!/袋|保冷|ろうそく|ロウソク|ローソク|キャンドル|箱代|送料/.test(x.name)});
  }
  return {date,items,unsure};
}
