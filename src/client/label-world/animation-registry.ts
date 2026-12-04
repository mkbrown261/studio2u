import type {AgentId} from './registry'
export type AnimationState='IDLE'|'GREETING'|'INTERACTING'|'WORKING'|'WALKING'|'CELEBRATING'
// Names come from independently reloaded GLBs, not assumed future capabilities.
export const animationCapabilities={
 researcher:{sourceAction:'Carla_Relaxed_Idle_v3.002',clips:{IDLE:'Animation'},staticFallback:false},
 reviewer:{sourceAction:'Eric_Stable_Scroll_Final.001',clips:{WORKING:'Animation'},staticFallback:true},
 executive:{sourceAction:'Studio2U procedural idle v1 (tools/blender/executive_idle.py)',clips:{IDLE:'Animation'},staticFallback:false},
 // Ben: owner-supplied Avaturn rig (Mixamo-standard bone names). Talking = hand gestures authored on
 // top of Idle by tools/ben_talking.py; plays when the visitor walks up to him or his team is working.
 partner:{sourceAction:'Avaturn IdleV4.2 (owner-supplied) + Studio2U Talking (tools/ben_talking.py)',clips:{IDLE:'Idle',INTERACTING:'Talking',WORKING:'Talking'},staticFallback:false}
} as const
export function availableAnimation(agent:AgentId,state:AnimationState,available:readonly string[]){
 const entry=animationCapabilities[agent as keyof typeof animationCapabilities];if(!entry)return {clip:null,paused:true,missing:true}
 const exact=(entry.clips as Partial<Record<AnimationState,string>>)[state];const fallback=(entry.clips as Partial<Record<AnimationState,string>>).IDLE||'Animation';const clip=available.includes(exact||fallback)?exact||fallback:null
 return {clip,paused:entry.staticFallback&&!exact,missing:!exact||!clip}
}
