// Curated, explicitly selectable models. Live admission verifies current prices and endpoint support;
// the catalogue is a recommendation, not permission to bill or an automatic model switch.
export const MODEL_PROFILES=Object.freeze([
 ['openai/gpt-4.1-nano','openai','Economy','Simple classification, extraction and formatting'],
 ['openai/gpt-4o-mini','openai','Economy','Short drafts, checks and routine research planning'],
 ['openai/gpt-4.1-mini','openai','Balanced','Implementation plans, longer structured drafts'],
 ['openai/gpt-4o','openai','Balanced','Creative and general analysis'],
 ['openai/gpt-4.1','openai','Advanced','Complex analysis and engineering review'],
 ['anthropic/claude-haiku-4.5','anthropic','Balanced','Editorial work, structured business briefs'],
 ['anthropic/claude-sonnet-4.6','anthropic','Advanced','Complex reasoning-free text review and coding plans']
].map(([model,provider,tier,recommended])=>Object.freeze({model,provider,tier,recommended,disableReasoning:provider==='anthropic',acceptCacheWrite:provider==='anthropic'})));
export function modelProfile(model){return MODEL_PROFILES.find(x=>x.model===model)||null}

// Advanced direct-text jobs get extra room; legacy sidecar stays on its original cap.
export function directOutputLimit(profile){return profile?.tier==="Advanced"?6144:profile?.tier==="Balanced"?4096:3072}
