export async function runningHubRequest(key,path,body) {
  const response = await fetch("https://www.runninghub.ai" + path, {
    method:"POST",headers:{Authorization:"Bearer " + key,"Content-Type":"application/json"},
    body:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(7000)
  });
  return response.ok ? response.json().catch(() => null) : null;
}

export async function runningHubGet(key,path,body) {
  const data = await runningHubRequest(key,path,body);
  return Number(data?.code) === 0 && data?.data ? data.data : null;
}

export function runningHubCheck(key) {
  return runningHubGet(key, "/uc/openapi/accountStatus", { apikey: key });
}

