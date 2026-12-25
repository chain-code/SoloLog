import { useRoute, useRouter } from "vue-router";
import { api, messageOf } from "../../api/index.ts";
import { confirmDanger } from "../../components/confirm.ts";
import { useUiStore } from "../../stores/ui.ts";
import { draftLabel, useWorkspaceStore } from "../../stores/workspace.ts";

export function useInboxActions(){
  const router=useRouter(),route=useRoute();
  const workspace=useWorkspaceStore(),ui=useUiStore();
  async function next(){
    workspace.clearFilter();
    const row=workspace.filtered[0];
    const query={draft:row?.id};
    if(route.name==="inbox") await router.replace({name:"inbox",query});
  }
  async function discard(id:string){
    if(workspace.busy || !await workspace.flush()) return;
    const binding=workspace.list.binding;
    const active=workspace.form?.id===id;
    try {
      const other=active?undefined:await api.workspace.draft.query({binding,id});
      const item=other??workspace.form;
      if(!item || item.id!==id) return;
      const files=(other?.files??workspace.files).map(f=>f.path).join("、");
      if(!await confirmDanger("删除「"+draftLabel(item)+"」"+(files?"和所属附件 "+files:"")+"？","删除待办","确认删除")) return;
      if(binding!==workspace.list.binding) return;
      if(other){
        await api.workspace.discard.mutate({id,binding,version:other.version});
        await workspace.refresh();
      } else if(workspace.form?.id===id && await workspace.discard()) await next();
    } catch(e){ui.error(messageOf(e));}
  }
  return {discard};
}
