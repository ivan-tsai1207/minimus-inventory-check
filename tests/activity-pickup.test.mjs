import assert from "node:assert/strict";
import test from "node:test";
import { command, database } from "./database.mjs";

test("從箱內抽貨同時更新來源與活動箱，重送只移一次", async () => {
  const db = await database();
  try {
    const sku = "COAT";
    const start = () => command(db, "inventory", "start", {
      title: "抽貨驗收", source: "fixture", asOf: "2026-12-12T00:00:00Z", mapping: {},
      items: [{ id: sku, name: "外套", color: "黑", size: "M", expected: 2 }],
    });
    const rpc = async (fn, values) => (await db.query(
      "select public."+fn+"("+values.map((_,i)=>"$"+(i+1)).join(",")+") v",values)).rows[0].v;
    const write = (fn,action,fields) => rpc(fn,[crypto.randomUUID(),action,JSON.stringify(fields)]);
    const wb = (action,fields) => write("warehouse_box_write",action,fields);
    const pack = (eventId,action,fields) => write("activity_packing_write",action,{eventId,...fields});
    const warehouse = () => rpc("warehouse_snapshot",[null]);
    const boxState = (id) => rpc("warehouse_box_snapshot",[id]);
    const targetState = (event,id) => rpc("activity_packing_snapshot",[event,id]);
    const targets = (product) => rpc("activity_pickup_targets",[product]);
    const move = (payload,key=crypto.randomUUID()) =>
      rpc("activity_pickup_from_warehouse",[key,JSON.stringify(payload)]);
    const list = [
      { name:"日本から持参",includeInPacking:true },
      { name:"台湾から持参",includeInPacking:true },
      { name:"歸還",includeInPacking:false },
    ];
    const items=[
      { id:sku,name:"外套",quantities:[1,1,0] },
      { id:"JP",name:"日本帶出",quantities:[1,0,0] },
      { id:"RETURN",name:"歸還",quantities:[0,0,1] },
    ];
    await pack(1,"import",{version:0,quantityColumns:list,items});
    const {box:target}=await pack(1,"create",{label:"活動箱"});
    assert.equal((await targets(sku))[0].needed,1);
    assert.deepEqual(await targets("JP"),[]);
    assert.deepEqual(await targets("RETURN"),[]);
    const {session}=await start();
    const {box}=await wb("create",{label:"台灣箱",location:"ZENLET"});
    const row=(await warehouse()).rows[0].id;
    async function scanDraft(sessionId,rowId,qty) {
      const {count}=await wb("begin",{box,session:sessionId});
      const scope={box,session:sessionId,count,row:rowId};
      for(let i=0;i<qty;i++) await wb("scan",{...scope,code:sku});
      return {...scope,version:(await boxState(box)).draft.revision};
    }
    await wb("finish",await scanDraft(session,row,2));
    const draft=await scanDraft(session,row,2);
    const payload={...draft,eventId:1,target,planVersion:1,targetVersion:0};
    await assert.rejects(move({...payload,targetVersion:7}),/STALE/);
    assert.equal((await boxState(box)).draft.items[0].qty,2);
    assert.equal((await warehouse()).rows[0].qty,2);
    assert.equal((await targetState(1,target)).confirmed,null);
    const key=crypto.randomUUID();
    assert.deepEqual(await move(payload,key),await move(payload,key));
    assert.equal((await boxState(box)).draft.items[0].qty,1);
    assert.equal((await boxState(box)).confirmed.items[0].qty,1);
    assert.deepEqual((await warehouse()).rows.map(({qty,box_qty})=>[qty,box_qty]),[[1,1]]);
    assert.equal((await targetState(1,target)).confirmed.items[0].qty,1);
    assert.deepEqual(await targets(sku),[]);
    const updated=(await boxState(box)).draft;
    await assert.rejects(move({...payload,version:updated.revision,targetVersion:1}),/ACTIVITY_PICKUP_FILLED/);
    await wb("finish",{...draft,version:updated.revision});
    assert.equal((await warehouse()).rows[0].qty,1);
    await command(db,"inventory","finish",{session,version:(await warehouse()).revision});

    const {activity:second}=await command(db,"event","create",{name:"其他場次",date:"2026-12-12"});
    await pack(second,"import",{version:0,quantityColumns:[{name:"任意欄",includeInPacking:true,taiwan:true}],
      items:[{id:sku,name:"外套",quantities:[1]}]});
    const {box:secondTarget}=await pack(second,"create",{label:"其他活動箱"});
    const {session:next}=await start();
    const nextDraft=await scanDraft(next,(await warehouse()).rows[0].id,1);
    await assert.rejects(move({...nextDraft,eventId:second,target,planVersion:1,targetVersion:1}),/BOX_REMOVED/);
    await move({...nextDraft,eventId:second,target:secondTarget,planVersion:1,targetVersion:0});
    assert.equal((await warehouse()).rows[0].qty,0);
    const empty=(await boxState(box));
    assert.deepEqual(empty.draft.items,[]);
    assert.deepEqual(empty.confirmed.items,[]);
    await wb("finish",{...nextDraft,version:empty.draft.revision,empty:true});
    assert.equal((await targetState(second,secondTarget)).confirmed.items[0].qty,1);
  } finally { await db.close(); }
});
