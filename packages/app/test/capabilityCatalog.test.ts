import {expect,it,vi} from "vitest";
import {choices} from "../src/renderer/stores/install.ts";

vi.mock("../src/renderer/api/index.ts",()=>({api:{}}));

it("CAP-01、PROJ-04 中文名、原名及用途均可定位同一资源",()=>{
  const item={type:"skill" as const,id:"123",title:"ssh-server-access",version:"12",folder:"运维",
    abilityInfo:{title:"服务器接入",description:"确认续期要求"}};
  for(const query of ["SSH","服务器","续期","运维"]){
    expect(choices([item],{query})).toEqual([item]);
  }
  expect(choices([item],{query:"服务器",type:"agent"})).toEqual([]);
});
