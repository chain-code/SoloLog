import { expect, it, vi } from "vitest";
import type { ResourceSummary } from "@sololog/core/contract";
import { refreshItems, refreshBatch, dragResource, endResourceDrag, dragging, resourceMenu, menu } from "../../src/renderer/shell/resourceActions.ts";

const sample:ResourceSummary = {type:"bookmark",title:"示例",folder:"阅读/网页",id:"a",description:"",path:"",private:false,inherited:false,missing:[],fileNames:[],version:"v",
  bookmark:{repoId:null,name:"repo",url:"https://github.com/test/repo",description:"说明",stars:0,forks:0,language:"",license:"",pushedAt:"",fetchedAt:"",note:""}};
const link:ResourceSummary = {...sample,id:"b",folder:"阅读",bookmark:{...sample.bookmark!,kind:"link"}};
const items:ResourceSummary[] = [sample,link,{...sample,id:"c",folder:"文章",bookmark:{...sample.bookmark!,fetchedAt:"2026"}},{...sample,id:"z",type:"tool",bookmark:undefined}];

it("WS-06 刷新范围只选本库和本目录后代，不把零 Star 或网页算成缺失",()=>{
  expect(refreshItems(items,"bookmark",{scope:"missing"})).toEqual([sample]);
  expect(refreshItems(items,"bookmark",{scope:"all"})).toHaveLength(3);
  expect(refreshItems(items,"bookmark",{scope:"folder",folder:"阅读"})).toEqual([sample,link]);
  expect(refreshItems(items,"bookmark",{scope:"one",id:"c"})).toEqual([items[2]]);
  expect(refreshItems(items,"tool",{scope:"retry",ids:["z","c"]})).toEqual([items[3]]);
});
it("WS-06 单项失败继续，停止后不再启动下一项", async()=>{
  const state = {done:0,stopped:false,title:"",failures:[]};
  const run = vi.fn(async (item:ResourceSummary)=>{
    if (item===sample) throw Error("连接超时");
    state.stopped=true;
  });
  await refreshBatch(items,state,run);
  expect(run).toHaveBeenCalledTimes(2);
  expect(state).toMatchObject({done:2,title:"示例",failures:[{id:"a",message:"连接超时"}]});
});
it("WS-07 拖放取消与右键菜单不共用目标",()=>{
  resourceMenu({clientX:8,clientY:22},sample);
  expect(menu.value).toMatchObject({x:8,y:22,item:sample});
  dragResource(new Event("dragstart") as DragEvent,link);
  expect(dragging.value).toEqual(link);
  expect(menu.value).toBeUndefined();
  endResourceDrag();
  expect(dragging.value).toBeUndefined();
});