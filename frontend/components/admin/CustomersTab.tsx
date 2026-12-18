"use client";
/** Khách hàng: hồ sơ theo SĐT hoặc kênh+tên tài khoản, hạng, tích điểm. */
import { useCallback, useEffect, useState } from "react";
import { Users } from "lucide-react";
import { apiFetch, formatDate, formatVND, parsePaginated, toNumber, unwrapEnvelope } from "@/lib/api";
import { textOf, type Row } from "@/lib/adminOps";
import { EmptyRow, LoadingRow, Notice, errorText, ghostBtnCls, inputCls, is401, labelCls, panelCls, primaryBtnCls, smallBtnCls, textareaCls } from "./adminUi";
import { tableWrapCls, tdCls, thCls, useSessionState } from "./listUi";
import { useArrowPagination } from "./adminShortcuts";
import { OpsModal } from "./opsUi";
import { toastError, toastSuccess } from "./adminToast";

const rows=(v:unknown):Row[]=>Array.isArray(v)?v as Row[]:[];
const obj=(v:unknown):Row=>v&&typeof v==="object"&&!Array.isArray(v)?v as Row:{};
const contacts=(r:Row)=>rows(r.contacts).map(c=>`${textOf(c.platform)}: ${textOf(c.handle??c.contact_value)}`).join(" · ")||"-";
const tierBadge=(r:Row)=><span className="inline-flex rounded-full bg-orange-500/15 px-2.5 py-1 text-xs font-semibold text-orange-300">{textOf(r.tier_label??r.tier)}</span>;

export default function CustomersTab({onUnauthorized,refreshNonce}:{onUnauthorized:()=>void;refreshNonce:number}){
 const [list,setList]=useState<Row[]>([]);const [count,setCount]=useState(0);const [page,setPage]=useSessionState("customers:page",1);
 const [q,setQ]=useSessionState("customers:q","");const [tier,setTier]=useSessionState("customers:tier","");const [loading,setLoading]=useState(true);
 const [error,setError]=useState<string|null>(null);const [msg,setMsg]=useState<string|null>(null);
 const [detail,setDetail]=useState<Row|null>(null);const [guestOrders,setGuestOrders]=useState<Row[]>([]);
 const [form,setForm]=useState({note:"",offer_note:"",phone:""});const [redeem,setRedeem]=useState("");
 const [mergeId,setMergeId]=useState("");const [assignIds,setAssignIds]=useState("");

 const load=useCallback(async()=>{
  setLoading(true);setError(null);
  try{
   const p=new URLSearchParams({page:String(page),page_size:"20"});
   if(q.trim())p.set("search",q.trim()); if(tier)p.set("tier",tier);
   const parsed=parsePaginated<Row>(await apiFetch<unknown>(`/admin/customers/?${p}`));
   setList(parsed.rows);setCount(parsed.count);
  }catch(err){if(is401(err))return onUnauthorized();setError(errorText(err,"Không tải được khách hàng."));}
  finally{setLoading(false);}
 },[page,q,tier,onUnauthorized]);
 useEffect(()=>{const t=setTimeout(()=>{void load();},q?400:0);return()=>clearTimeout(t);},[load,refreshNonce,q]);

 const open=async(r:Row)=>{
  if(r.is_guest||tier==="GUEST"){setDetail(r);return;}
  try{const d=obj(unwrapEnvelope(await apiFetch<unknown>(`/admin/customers/${r.id}/`)));setDetail(d);
   setForm({note:String(d.note??""),offer_note:String(d.offer_note??""),phone:String(d.phone??"")});
   const g=parsePaginated<Row>(await apiFetch<unknown>("/admin/customers/guest-orders/?page_size=50"));setGuestOrders(g.rows);
  }catch(err){if(is401(err))return onUnauthorized();setError(errorText(err,"Không tải được hồ sơ."));}
 };
 const act=async(fn:()=>Promise<unknown>,ok:string)=>{
  setError(null);setMsg(null);
  try{await fn();setMsg(ok);toastSuccess(ok);await load();if(detail&&detail.id)await open(detail);}
  catch(err){if(is401(err))return onUnauthorized();const m=errorText(err,"Thao tác thất bại.");setError(m);toastError(m);}
 };
 useArrowPagination({page,totalPages:Math.max(1,Math.ceil(count/20)),loading,onPage:setPage});
 const id=detail?.id;
 return <section>
  <h2 className="flex items-center gap-2.5 text-2xl font-black tracking-tight text-white uppercase italic"><Users className="size-6 text-orange-500"/>{`Khách hàng`}</h2>
  <p className="mt-1 max-w-prose text-sm text-emerald-100/60">Hồ sơ gom theo số điện thoại, hoặc kênh + tên tài khoản Facebook/TikTok/Zalo. Không có định danh là khách vãng lai, không tích điểm.</p>
  <div className="mt-4 space-y-3">{error&&<Notice kind="error">{error}</Notice>}{msg&&<Notice kind="success">{msg}</Notice>}</div>
  <div className={`${panelCls} mt-5`}>
   <div className="grid gap-4 sm:grid-cols-[1fr_220px]">
    <div><label className={labelCls}>Tìm khách</label><input className={inputCls} value={q} onChange={e=>{setQ(e.target.value);setPage(1);}} placeholder="Tên, SĐT, Facebook/TikTok/Zalo…"/></div>
    <div><label className={labelCls}>Hạng khách</label><select className={inputCls} value={tier} onChange={e=>{setTier(e.target.value);setPage(1);}}>
     <option value="">Tất cả</option><option value="MOI">Mới</option><option value="QUEN">Quen</option><option value="VIP">VIP</option><option value="GUEST">Khách vãng lai</option></select></div>
   </div>
   {loading&&list.length===0?<div className="mt-5"><LoadingRow label="Đang tải khách hàng…"/></div>:!loading&&list.length===0?<div className="mt-5"><EmptyRow label="Chưa có khách hàng nào khớp bộ lọc." hint="Khách đặt hàng online hoặc được ghi nhận tại quầy sẽ xuất hiện ở đây."/></div>:(
   <div className={`${tableWrapCls} mt-5`}><table className="w-full min-w-[980px] text-sm">
    <thead><tr>
     <th className={`${thCls} text-left`}>Khách hàng</th><th className={`${thCls} text-left`}>Liên hệ</th>
     <th className={`${thCls} text-center`}>Hạng</th><th className={`${thCls} text-right`}>Đơn hoàn thành</th>
     <th className={`${thCls} text-right`}>Tổng tiền hàng</th><th className={`${thCls} text-right`}>Sản phẩm</th>
     <th className={`${thCls} text-right`}>Điểm</th><th className={`${thCls} text-left`}>Mua gần nhất</th>
     <th className={`${thCls} text-right`}>Thao tác</th></tr></thead>
    <tbody>{list.map((r,i)=><tr key={String(r.id??i)}>
     <td className={`${tdCls} text-left font-medium text-white`}>{textOf(r.full_name)}{rows(r.possible_duplicates).length>0&&<span className="ml-2 rounded-full bg-red-400/15 px-2 py-0.5 text-xs text-red-300">Có thể trùng</span>}</td>
     <td className={`${tdCls} text-left`}>{textOf(r.phone)}<div className="text-xs text-emerald-100/50">{contacts(r)}</div></td>
     <td className={`${tdCls} text-center`}>{tierBadge(r)}</td>
     <td className={`${tdCls} text-right tabular-nums`}>{toNumber(r.completed_orders)}</td>
     <td className={`${tdCls} text-right tabular-nums`}>{formatVND(r.total_product_amount)}</td>
     <td className={`${tdCls} text-right tabular-nums`}>{toNumber(r.total_items)}</td>
     <td className={`${tdCls} text-right tabular-nums`}>{toNumber(r.loyalty_points)}</td>
     <td className={`${tdCls} text-left tabular-nums`}>{r.last_order_at?formatDate(r.last_order_at):"-"}</td>
     <td className={`${tdCls} text-right`}><button className={smallBtnCls} onClick={()=>void open(r)}>Chi tiết</button></td></tr>)}
    </tbody></table></div>)}
   <div className="mt-4 flex items-center justify-between text-sm"><span className="tabular-nums">{count} khách</span>
    <div className="flex gap-2"><button className={ghostBtnCls} disabled={page<=1} onClick={()=>setPage(page-1)}>Trước</button>
    <span className="self-center tabular-nums">Trang {page}</span>
    <button className={ghostBtnCls} disabled={list.length<20} onClick={()=>setPage(page+1)}>Sau</button></div></div>
  </div>

  {detail&&<OpsModal title={textOf(detail.full_name)} subtitle="Hồ sơ khách hàng" badge={tierBadge(detail)} onClose={()=>setDetail(null)} maxWidth="max-w-5xl">
   <h4 className="font-semibold text-white">Tổng quan mua hàng</h4>
   <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-sm">
    {[["Lần đầu mua",detail.first_order_at?formatDate(detail.first_order_at):"-"],["Mua gần nhất",detail.last_order_at?formatDate(detail.last_order_at):"-"],
      ["Tổng tiền hàng",formatVND(detail.total_product_amount)],["Điểm hiện có",String(toNumber(detail.loyalty_points))],
      ["Địa chỉ gần nhất",textOf(detail.latest_address)],["Liên hệ",contacts(detail)]].map(([k,v])=>
      <div key={k}><div className="text-emerald-100/50">{k}</div><div className="mt-1 font-medium text-white tabular-nums">{v}</div></div>)}
   </div>
   {rows(detail.top_products).length>0&&<div className="mt-5"><h4 className="font-semibold text-white">Sản phẩm hay mua</h4>
    <ul className="mt-2 space-y-1 text-sm">{rows(detail.top_products).map((p,i)=><li key={i} className="flex justify-between gap-4"><span className="text-left">{textOf(p.product_name??p.name)}</span><span className="text-right tabular-nums">{toNumber(p.quantity)} SP</span></li>)}</ul></div>}
   {rows(detail.points_history).length>0&&<div className="mt-5"><h4 className="font-semibold text-white">Lịch sử điểm</h4>
    <ul className="mt-2 space-y-1 text-sm">{rows(detail.points_history).map((p,i)=><li key={i} className="flex justify-between gap-4"><span className="text-left tabular-nums">{formatDate(p.created_at)} · {textOf(p.reason??p.note)}</span><span className="text-right tabular-nums">{toNumber(p.points)>0?"+":""}{toNumber(p.points)}</span></li>)}</ul></div>}
   {rows(detail.orders).length>0&&<div className="mt-5"><h4 className="font-semibold text-white">Đơn hàng gần đây</h4>
    <ul className="mt-2 space-y-1 text-sm">{rows(detail.orders).map((o,i)=><li key={i} className="flex justify-between gap-4"><span className="text-left">{textOf(o.order_no)} · {formatDate(o.order_date??o.created_at)}</span><span className="text-right tabular-nums">{formatVND(o.product_total)}</span></li>)}</ul></div>}
   {!detail.is_guest&&id!==undefined&&<>
    <h4 className="mt-6 font-semibold text-white">Chăm sóc & ưu đãi</h4><div className="mt-3 grid gap-4 sm:grid-cols-3">
     <div><label className={labelCls}>Số điện thoại</label><input className={inputCls} value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></div>
     <div><label className={labelCls}>Ghi chú chăm sóc</label><textarea className={textareaCls} value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></div>
     <div><label className={labelCls}>Ưu đãi riêng</label><textarea className={textareaCls} value={form.offer_note} onChange={e=>setForm({...form,offer_note:e.target.value})}/></div>
    </div>
    <div className="mt-4 flex flex-wrap justify-end gap-2">
     <button data-enter-save className={primaryBtnCls} onClick={()=>void act(()=>apiFetch(`/admin/customers/${id}/`,{method:"PATCH",body:JSON.stringify(form)}),"Đã lưu hồ sơ khách.")}>Lưu hồ sơ</button>
    </div>
    <h4 className="mt-6 font-semibold text-white">Điểm & gộp hồ sơ</h4><div className="mt-3 grid gap-4 lg:grid-cols-3">
     <div><label className={labelCls}>Đổi điểm</label><div className="flex gap-2"><input className={inputCls} inputMode="numeric" value={redeem} onChange={e=>setRedeem(e.target.value)} placeholder="Số điểm"/>
      <button className={smallBtnCls} onClick={()=>void act(()=>apiFetch(`/admin/customers/${id}/redeem-points/`,{method:"POST",body:JSON.stringify({points:Number(redeem)})}),"Đã đổi điểm.")}>Đổi</button></div></div>
     <div><label className={labelCls}>Gộp hồ sơ trùng (ID hồ sơ nguồn)</label><div className="flex gap-2"><input className={inputCls} value={mergeId} onChange={e=>setMergeId(e.target.value)} placeholder={rows(detail.possible_duplicates).map(d=>String(d.id)).join(", ")||"ID"}/>
      <button className={smallBtnCls} onClick={()=>void act(()=>apiFetch(`/admin/customers/${id}/merge/`,{method:"POST",body:JSON.stringify({source_id:Number(mergeId)})}),"Đã gộp hồ sơ.")}>Gộp</button></div></div>
     <div><label className={labelCls}>Gán đơn vãng lai (ID đơn, cách nhau dấu phẩy)</label><div className="flex gap-2"><input className={inputCls} value={assignIds} onChange={e=>setAssignIds(e.target.value)} placeholder={guestOrders.slice(0,3).map(o=>String(o.id)).join(", ")}/>
      <button className={smallBtnCls} onClick={()=>void act(()=>apiFetch(`/admin/customers/${id}/assign-guest-orders/`,{method:"POST",body:JSON.stringify({order_ids:assignIds.split(",").map(s=>Number(s.trim())).filter(Boolean)})}),"Đã gán đơn vãng lai.")}>Gán</button></div></div>
    </div>
   </>}
  </OpsModal>}
 </section>;
}
