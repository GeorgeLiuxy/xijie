import type { Post } from './model'
import { WORLDS, worldPreview } from './worlds'

// Local echoes historically stored the stock photo URL. Keep service and personal media untouched.
export function postPhotoSource(post: Post, src: string, night: boolean) {
  const world = post.world
  const stockScene = post.kind === 'world' || post.kind === 'echo'
  return !post.serverId && stockScene && world && src === WORLDS[world].img ? worldPreview(world, night) : src
}
