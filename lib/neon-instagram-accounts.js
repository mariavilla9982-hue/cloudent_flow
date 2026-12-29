// Account identity is derived from the trusted database row, never from a client-supplied token key.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const instagramIdValid=value=>/^[0-9]{5,30}$/.test(String(value||""));
export const instagramUsername=value=>String(value||"").trim().replace(/^@/,"").toLowerCase();
export const instagramUsernameValid=value=>/^[a-z0-9._]{1,30}$/.test(value);
export const instagramAccountIdValid=value=>UUID.test(String(value||""));
const legacy={
  "c5f2fdd6-00e8-4ca7-adb8-281aa922ad0a":{credential:"meta_jujuh",externalId:"17841447116455294"},
  "baab42af-479d-4501-88d6-598be5c4e768":{credential:"meta_japinhahbr",externalId:"17841455919963997"}
};
export function instagramCredentialKey(id,externalId){
  if(!instagramAccountIdValid(id)||!instagramIdValid(externalId))throw new Error("instagram_account_identity_invalid");
  const known=legacy[id];
  if(known&&known.externalId!==String(externalId))throw new Error("instagram_account_mapping_mismatch");
  return known?.credential||"meta_ig_"+String(id).toLowerCase();
}
export function instagramTarget(row,{requireEnabled=true}={}){
  if(!row||(requireEnabled&&row.enabled!==true))return null;
  const id=String(row.id||""),externalId=String(row.external_account_id||""),username=instagramUsername(row.config?.username||row.account_label);
  if(!instagramAccountIdValid(id)||!instagramIdValid(externalId)||!instagramUsernameValid(username))return null;
  if(["disconnected","needs_reconfiguration","reconnect_required"].includes(String(row.config?.status||"").toLowerCase())&&requireEnabled)return null;
  const authorizedSource=(row.config?.source==="neon-meta-unified-login"&&row.config?.api_mode==="unified_login")||(row.config?.source==="neon-instagram-direct-login"&&row.config?.api_mode==="instagram_login");
  if(!legacy[id]&&(!authorizedSource||row.config?.token_storage!=="neon_encrypted_vault"))return null;
  try{return {id,externalId,username,credential:instagramCredentialKey(id,externalId),config:row.config||{},enabled:row.enabled===true}}catch{return null}
}
export async function loadInstagramTargets(db,workspace){
  const rows=await db.query("select id,external_account_id,account_label,enabled,config from public.platform_accounts where platform='instagram' and workspace_id=$1::uuid and enabled and config->>'token_storage'='neon_encrypted_vault' order by created_at,id",[workspace]);
  return rows.map(row=>instagramTarget(row)).filter(Boolean);
}
export function chooseInstagramAsset(data,requested=""){
  const rows=Array.isArray(data?.data)?data.data:[];
  const ids=[...new Set(rows.map(item=>String(item?.id||"")).filter(instagramIdValid))];
  if(!ids.length)return {error:"instagram_account_not_shared"};
  if(!requested){
    if(ids.length!==1||data?.paging?.next)return {error:"instagram_select_one_account"};
    return {id:ids[0]};
  }
  const matches=rows.filter(item=>instagramUsername(item?.username)===requested&&instagramIdValid(item?.id));
  const unique=[...new Set(matches.map(item=>String(item.id)))];
  if(unique.length===1)return {id:unique[0]};
  if(unique.length>1)return {error:"instagram_select_one_account"};
  if(ids.length===1&&!data?.paging?.next)return {id:ids[0]};
  return {error:"instagram_account_not_shared"};
}

