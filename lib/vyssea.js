import { validateWorkflowNodes } from "../supabase/functions/_shared/genjutsu-readiness.ts";

export const VYSSEA = "2137936995351973889";
export const variants = {24:"148",30:"170"};
const mapping = [
  ["1","VHS_LoadVideo","video"],["2","LoadImage","image"],
  ["159","ComfySwitchNode","switch"],["217","StringConcatenate","string_b"],
  ["148","SaveVideo","video"],["170","SaveVideo","video"]
];

export function validateVyssea(data){
  validateWorkflowNodes(data,mapping);
}

// Preserve the trigger in string_a and the delimiter saved in RunningHub.
export function vysseaInputs(checked){
  const field = name => checked.nodeInfoList.find(item=>item.fieldName===name)?.fieldValue;
  const video=field("video"), image=field("image"), prompt=field("value");
  if(!video || !image || !prompt?.trim()) throw new Error("vyssea_inputs_missing");
  return {workflowId:VYSSEA,instanceType:"plus",nodeInfoList:[
    {nodeId:"1",fieldName:"video",fieldValue:video},
    {nodeId:"2",fieldName:"image",fieldValue:image},
    {nodeId:"159",fieldName:"switch",fieldValue:true},
    {nodeId:"217",fieldName:"string_b",fieldValue:prompt}
  ]};
}
