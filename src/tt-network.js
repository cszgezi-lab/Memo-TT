import {geminiBase,geminiModel,geminiEndpoint,buildGeminiChatRequestBody} from './provider-gemini.js';

const NATIVE_CHAT_BODY_KEYS = new Set([
  'messages', 'model', 'stream', 'temperature', 'max_tokens',
  'top_p', 'stop', 'tools', 'tool_choice',
  'frequency_penalty', 'presence_penalty', 'seed', 'user',
]);

function extraCustomIncludeBody(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const extra = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value !== undefined && !NATIVE_CHAT_BODY_KEYS.has(key)) extra[key] = value;
  }
  return Object.keys(extra).length ? JSON.stringify(extra) : '';
}

/** TT v2.2.0 public compatibility route. No host secret lookup or global fetch patch. */
export function createProductFetch(host, fetchImpl) {
  const hasExplicit = fetchImpl !== undefined;
  const invokeFetch = (url, init) => {
    if (hasExplicit) return fetchImpl.call(host, url, init);
    if (typeof host?.fetch === 'function') return host.fetch(url, init);
    return globalThis.fetch(url, init);
  };
  const transport = async (url, init = {}) => {
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol)) throw new Error('API 地址只支持 HTTP(S)');
    if (host?.__TAURITAVERN__?.api && target.pathname.endsWith('/models') && !target.search && !target.hash && init.method === 'GET') {
      // Same native route used by TT's model picker. The custom reverse-proxy
      // branch uses only this plugin's headers, never the user's main-chat key.
      return invokeFetch('/api/backends/chat-completions/status', {
        method:'POST', signal:init.signal, headers:{'content-type':'application/json'},
        body:JSON.stringify({chat_completion_source:'custom',custom_api_format:'openai_compat',
          custom_url:'',reverse_proxy:target.href.slice(0,-'/models'.length),proxy_password:'',
          custom_include_headers:JSON.stringify(init.headers??{}),bypass_status_check:false}),
      });
    }
    if (host?.__TAURITAVERN__?.api && target.pathname.endsWith('/chat/completions') && !target.search && !target.hash && (init.method ?? 'POST') === 'POST') {
      const payload = JSON.parse(init.body ?? '{}');
      const base = target.href.slice(0, -'/chat/completions'.length);
      // Empty custom_url selects the reverse_proxy branch, whose only key is
      // proxy_password (empty here). Headers contain only this plugin's key.
      // This is local native transport, not a separate remote proxy service.
      return invokeFetch('/api/backends/chat-completions/generate', {
        method: 'POST', signal: init.signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, stream: payload.stream===true, type: 'quiet', chat_completion_source: 'custom', custom_api_format: 'openai_compat', custom_url: '', reverse_proxy: base, proxy_password: '', custom_include_headers: JSON.stringify(init.headers ?? {}), custom_include_body: extraCustomIncludeBody(payload) }),
      });
    }
    return invokeFetch(url, init);
  };
  const productFetch=async (url,init={})=>{
    try{return await transport(url,init);}
    catch(error){
      let native=false;
      try{
        const target=new URL(url);
        native=Boolean(host?.__TAURITAVERN__?.api&&!target.search&&!target.hash&&((target.pathname.endsWith('/models')&&init.method==='GET')||(target.pathname.endsWith('/chat/completions')&&(init.method??'POST')==='POST')));
      }catch{/* keep original error when url is malformed */}
      // A rejected WebView fetch cannot distinguish CORS from DNS/TLS failures.
      // Record only the route, never raw URLs, request text or credentials.
      if(error&&typeof error==='object')error.details={...error.details,transport:native?'tt_native':'browser_direct'};
      throw error;
    }
  };
  productFetch.gemini=async (profile,resource,payload,init)=>{
    if(!host?.__TAURITAVERN__?.api){
      const endpoint=geminiEndpoint(profile.url,resource,{model:payload?.model??profile.model,stream:payload?.stream});
      return invokeFetch(endpoint,{...init,...(resource==='models'?{}:{body:JSON.stringify(buildGeminiChatRequestBody(payload))})});
    }
    const upstream={
      chat_completion_source:'makersuite',
      reverse_proxy:geminiBase(profile.url),
      proxy_password:'',
      custom_include_headers:JSON.stringify(init.headers),
    };
    const list=resource==='models';
    if(!list){
      const format=payload?.response_format;
      const supported=['messages','max_tokens','temperature','top_p','top_k','seed','stop','tools','tool_choice'];
      const generation=Object.fromEntries(supported.filter(key=>Object.hasOwn(payload,key)).map(key=>[key,payload[key]]));
      if(typeof generation.stop==='string')generation.stop=[generation.stop];
      Object.assign(upstream,generation,{
        model:geminiModel(payload.model??profile.model),
        type:'quiet',use_sysprompt:true,stream:payload.stream===true,
        // Keep the upstream's default safety settings instead of TT's defaults.
        custom_exclude_body:JSON.stringify(['safetySettings']),
        ...(format?.type==='json_object'||format?.type==='json_schema'?{responseMimeType:'application/json'}:{}),
        ...(format?.type==='json_schema'?{responseSchema:format.json_schema.schema}:{}),
      });
    }
    try{
      return await invokeFetch('/api/backends/chat-completions/'+(list?'status':'generate'),{
        method:'POST',signal:init.signal,headers:{'content-type':'application/json'},body:JSON.stringify(upstream),
      });
    }catch(error){
      if(error&&typeof error==='object')error.details={...error.details,transport:'tt_native'};
      throw error;
    }
  };
  return productFetch;
}
