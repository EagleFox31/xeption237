/**
 * Xeption is an EVENT PRODUCER, never a direct WAHA provider client.
 *
 * Its existing durable outbox/cron sends a versioned event to Trigenys Notify.
 * Trigenys Notify owns the WAHA credentials, WhatsApp session and group.
 *
 * The WhatsApp channel remains disabled until WAHA_ENABLED=true and the
 * separate server-to-server ingress key has been configured.
 */
import {
  notificationLink,
  type EnvReader,
  type StaffNotification,
  type StaffNotifyChannel,
  type StaffNotifyContext,
} from '../staffNotify.ts';
import {extractNotificationFacts} from '../staffNotifyFacts.ts';
import {isWeeklyDigest,trimWeeklyDigest,type WeeklyDigestFacts} from '../weeklyDigest.ts';

export const WAHA_DEFAULT_EVENT_TYPES = [
  'order_created', 'order_paid', 'troc_submitted', 'troc_offer_revised', 'voucher_expiring', 'stock_out', 'stock_low', 'store_cash_report',
  'debt_overdue','order_delivered','order_cancelled','order_unreachable','order_stale','weekly_digest'
];

/**
 * Staff events deliberately NOT relayed to WhatsApp (no alias). Every DEFAULT_STAFF_EVENT_TYPES
 * entry must be either aliased below or listed here, with its reason (tests/waha-notify-channel).
 */
export const WAHA_EXCLUDED_EVENT_TYPES: Record<string,string> = {
  troc_completed:'Telegram only: back-office follow-up of a trade-in already handled',
  troc_refused:'Telegram only: back-office follow-up of a trade-in already handled',
  pos_sale:'Counter sale: the seller is present, a group message would be noise',
  stock_correction:'Internal stock audit trail, not an operational alert',
  troc_stale:'Not yet in Trigenys Notify ALLOWED_TYPES (barter.stale): add both sides together',
  daily_digest:'Multi-line digest format, Telegram only for now'
};

export const NOTIFY_EVENT_ALIASES: Record<string,string> = {
  order_created:'order.created',
  order_paid:'order.paid',
  order_delivered:'order.delivered',
  order_cancelled:'order.cancelled',
  order_unreachable:'order.unreachable',
  order_stale:'order.stale',
  stock_low:'inventory.stock_low',
  stock_out:'inventory.stock_out',
  product_missing_image:'catalog.product_missing_image',
  troc_submitted:'barter.requested',
  troc_offer_revised:'barter.offer_revised',
  voucher_expiring:'barter.voucher_expiring',
  marketplace_listed:'marketplace.listing_created',
  store_cash_report:'cash_report.closed',
  debt_overdue:'finance.debt_overdue',
  weekly_digest:'report.weekly_digest'
};
// Every alias must also be in Trigenys Notify's ALLOWED_TYPES, or it is rejected with HTTP 400.

/** Trigenys Notify rejects bodies over 4096 bytes; keep a margin. */
const MAX_EVENT_BYTES = 4000;

const DISPATCH_URL =
  'https://trigenys-notify-staging-api.lawrynnjennifer.workers.dev/v1/dispatch/xeption/whatsapp';

/** Hydrate only persisted timestamps in one read; never invent a time on retry. */
export async function withNotificationDates(
  rows:StaffNotification[],
  read:(ids:string[])=>Promise<Array<{id:string;created_at:string}>>
):Promise<StaffNotification[]>{
  if(!rows.length)return rows;
  const dates=new Map((await read([...new Set(rows.map(r=>r.notification_id))]))
    .map(r=>[r.id,r.created_at]));
  return rows.map(row=>{
    const created_at=dates.get(row.notification_id);
    if(!created_at)throw Error('NOTIFICATION_SNAPSHOT_MISSING');
    return {...row,created_at};
  });
}

/** Canonical envelope with allowlisted business facts, never raw title/message/contact data. */
export function toNotifyEvent(n:StaffNotification, _ctx:StaffNotifyContext) {
  const type=NOTIFY_EVENT_ALIASES[n.event_type];
  if(!type) throw new Error('UNSUPPORTED_NOTIFY_EVENT');
  const kind=type.startsWith('inventory.')?'inventory':
    type.startsWith('catalog.')?'catalog':
    type.startsWith('barter.')?'barter':
    type.startsWith('order.')?'order':
    type.startsWith('cash_report.')?'cash_report':
    type.startsWith('finance.')?'finance':
    type.startsWith('report.')?'report':'marketplace';
  if(!n.created_at||!Number.isFinite(Date.parse(n.created_at)))
    throw new Error('NOTIFICATION_TIMESTAMP_REQUIRED');
  const facts=extractNotificationFacts(n);
  const resourceId=n.link_to_id&&/^[a-zA-Z0-9._:-]{1,128}$/.test(n.link_to_id)
    ?n.link_to_id:n.notification_id;
  const event={
    version:1,project:'xeption',id:n.notification_id,type,
    occurredAt:new Date(n.created_at).toISOString(),
    priority:n.event_type==='stock_out'||n.event_type==='order_created'?'critical':
      n.event_type==='stock_low'||n.event_type==='troc_submitted'||n.event_type==='troc_offer_revised'||n.event_type==='store_cash_report'||n.event_type==='voucher_expiring'||n.event_type==='order_paid'||
      n.event_type==='order_stale'||n.event_type==='order_unreachable'?'high':'normal',
    resource:{kind,id:resourceId},
    audience:'staff',
    ...(facts?{facts}:{}),
    // Do not use a client-controlled origin from message or source settings.
    // The weekly digest has no link: Notify prefixes links with an emoji (validated format: none).
    ...(isWeeklyDigest(n)?{}:{actionUrl:notificationLink(n,{siteUrl:'https://www.xeptionetwork.shop'}).url})
  };
  // Deterministic trim: a long basket keeps its first lines, the total stays exact.
  const items=Array.isArray(facts?.items)?facts.items:undefined;
  const size=()=>new TextEncoder().encode(JSON.stringify(event)).length;
  while(items&&items.length>1&&size()>MAX_EVENT_BYTES)items.pop();
  if(isWeeklyDigest(n)&&facts)trimWeeklyDigest(facts as unknown as WeeklyDigestFacts,size,MAX_EVENT_BYTES);
  return event;
}

/** This ID is stable to preserve Xeption's (notification_id, channel) outbox. */
export const createWahaChannel = (
  env:EnvReader,fetchImpl:typeof fetch=fetch
):StaffNotifyChannel|null => {
  if(env('WAHA_ENABLED')!=='true') return null;
  const ingestKey=env('XEPTION_NOTIFY_INGEST_KEY')??'';
  if(ingestKey.length<32)return null;
  const types=(env('WAHA_EVENT_TYPES')??WAHA_DEFAULT_EVENT_TYPES.join(','))
    .split(',').map(s=>s.trim()).filter(s=>s in NOTIFY_EVENT_ALIASES);
  if(!types.length)return null;
  return {
    id:'whatsapp_waha',
    eventTypes:[...new Set(types)],
    async send(notification,ctx) {
      try {
        const event=toNotifyEvent(notification,ctx);
        const res=await fetchImpl(DISPATCH_URL,{
          method:'POST',
          headers:{
            'Content-Type':'application/json',
            'Accept':'application/json',
            'x-notify-auth':ingestKey
          },
          body:JSON.stringify(event),
          signal:AbortSignal.timeout(35000)
        });
        // HTTP 202 is acceptance by Trigenys Notify's WAHA provider.
        // No provider credential nor WhatsApp group ID exists in Xeption.
        if(res.status===202)return null;
        // Trigenys Notify publishes a narrow error-code contract.
        // Record ONLY allowlisted values; never log response bodies,
        // credentials, chat IDs, phone numbers or customer data.
        const knownCodes = new Set([
          'CHANNEL_DISABLED', 'WAHA_NOT_CONFIGURED',
          'WAHA_INVALID_CONFIG', 'INGEST_NOT_CONFIGURED',
          'UNAUTHORIZED', 'NETWORK_ERROR', 'NETWORK_TIMEOUT', 'NETWORK_TRANSPORT', 'PROVIDER_UNAVAILABLE',
          'PROVIDER_REJECTED', 'RATE_LIMITED', 'INVALID_EVENT'
        ]);
        let detail = '';
        if(res.status===503 || res.status===502) {
          try {
            const body = await res.json() as {error?:unknown};
            if(typeof body?.error === 'string' && knownCodes.has(body.error)) {
              detail = '_' + body.error;
            }
          }catch { /* do not inspect provider content */ }
        }
        return 'notify_http_'+res.status+detail;
      }catch{
        return 'notify_network_error';
      }
    }
  };
};
