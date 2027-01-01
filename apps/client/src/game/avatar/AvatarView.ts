import Phaser from 'phaser'
import type { Facing, PlayerStatus } from '@vo/shared'
import { statusColorNumber } from '../../ui/statusColors.ts'
import { avatarDepth, DEPTH } from '../depth.ts'
import { AVATAR_FRAME } from './avatarArt.ts'
import { ensureAvatarTexture, idleFrame, sitFrame, walkAnimKey } from './avatarTextures.ts'

export type AvatarPose = 'idle' | 'walk' | 'sit'

export interface AvatarLook {
  name: string
  color: string
  status: PlayerStatus
  // The devices that are on; both off also for people who did not join the call.
  mic: boolean
  cam: boolean
}

// The name tag sits just above the hair (frame row 7).
const TAG_Y = -AVATAR_FRAME.height / 2 + 5
const TAG_BACKGROUND = 'rgba(20, 24, 32, 0.72)'
const TAG_STYLE: Phaser.Types.GameObjects.Text.TextStyle = {
  fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
  fontSize: '10px',
  color: '#ffffff',
  backgroundColor: TAG_BACKGROUND,
  padding: { left: 11, right: 4, top: 1, bottom: 1 },
  resolution: 3,
}

const TAG_SPEAKING = 'rgba(20, 108, 62, 0.92)'
const SPEAKING_COLOR = 0x35c46a
// The ring lies around the feet, just under the avatar's own depth.
const RING = { width: 26, height: 13, y: AVATAR_FRAME.height / 2 - 4 } as const

const copyLook = ({ name, color, status, mic, cam }: AvatarLook): AvatarLook => ({ name, color, status, mic, cam })

export type SpriteFactory = (textureKey: string, frame: number) => Phaser.GameObjects.Sprite

// One avatar on the map: the sprite, a name tag, a status dot (DND: red with a white bar), a badge with the devices
// that are on, and a ring while the person speaks. Position the sprite, then call sync().
export class AvatarView {
  readonly sprite: Phaser.GameObjects.Sprite
  private readonly tag: Phaser.GameObjects.Text
  private readonly dot: Phaser.GameObjects.Arc
  private readonly dndBar: Phaser.GameObjects.Rectangle
  private readonly devices: Phaser.GameObjects.Graphics
  private readonly ring: Phaser.GameObjects.Ellipse
  private textureKey: string
  private look: AvatarLook
  private dir: Facing
  private posture: AvatarPose = 'idle'
  private isSpeaking = false

  constructor(scene: Phaser.Scene, look: AvatarLook, dir: Facing, makeSprite: SpriteFactory) {
    this.look = copyLook(look)
    this.dir = dir
    this.textureKey = ensureAvatarTexture(scene, look.color)
    this.sprite = makeSprite(this.textureKey, idleFrame(dir))
    this.tag = scene.add.text(0, 0, look.name, TAG_STYLE).setOrigin(0.5, 1).setDepth(DEPTH.labels)
    // The game uses nearest filtering for pixel art; text looks better smoothed.
    this.tag.texture.setFilter(Phaser.Textures.FilterMode.LINEAR)
    this.dot = scene.add.circle(0, 0, 2.5, statusColorNumber(look.status)).setStrokeStyle(1, 0x000000, 0.6).setDepth(DEPTH.labels + 1)
    this.dndBar = scene.add.rectangle(0, 0, 3, 1, 0xffffff).setDepth(DEPTH.labels + 2).setVisible(look.status === 'dnd')
    this.devices = scene.add.graphics().setDepth(DEPTH.labels)
    drawDeviceBadge(this.devices, look, this.tag.height)
    this.ring = scene.add.ellipse(0, 0, RING.width, RING.height).setStrokeStyle(2, SPEAKING_COLOR).setVisible(false)
    this.sync()
  }

  get facing(): Facing {
    return this.dir
  }

  get pose(): AvatarPose {
    return this.posture
  }

  get speaking(): boolean {
    return this.isSpeaking
  }

  setSpeaking(speaking: boolean): void {
    if (speaking === this.isSpeaking) return
    this.isSpeaking = speaking
    this.ring.setVisible(speaking)
    this.tag.setBackgroundColor(speaking ? TAG_SPEAKING : TAG_BACKGROUND)
  }

  setLook(look: AvatarLook): void {
    if (look.color !== this.look.color) {
      this.textureKey = ensureAvatarTexture(this.sprite.scene, look.color)
      this.sprite.setTexture(this.textureKey, this.posture === 'sit' ? sitFrame(this.dir) : idleFrame(this.dir))
      this.applyPose(true)
    }
    if (look.name !== this.look.name) this.tag.setText(look.name)
    if (look.status !== this.look.status) {
      this.dot.setFillStyle(statusColorNumber(look.status))
      this.dndBar.setVisible(look.status === 'dnd')
    }
    if (look.mic !== this.look.mic || look.cam !== this.look.cam) drawDeviceBadge(this.devices, look, this.tag.height)
    // The look may be a live state object, so keep a copy to compare with.
    this.look = copyLook(look)
  }

  // Seated wins over moving.
  setPose(dir: Facing, moving: boolean, seated = false): void {
    const posture: AvatarPose = seated ? 'sit' : moving ? 'walk' : 'idle'
    if (dir === this.dir && posture === this.posture) return
    this.dir = dir
    this.posture = posture
    this.applyPose(false)
  }

  // Name tag, dot, badge, ring and draw order follow the sprite.
  sync(): void {
    const { x, y } = this.sprite
    this.sprite.setDepth(avatarDepth(y))
    this.tag.setPosition(x, y + TAG_Y)
    this.dot.setPosition(x - this.tag.width / 2 + 6, y + TAG_Y - this.tag.height / 2)
    this.dndBar.setPosition(this.dot.x, this.dot.y)
    this.devices.setPosition(x + this.tag.width / 2, y + TAG_Y - this.tag.height)
    this.ring.setPosition(x, y + RING.y).setDepth(avatarDepth(y) - 0.000_001)
  }

  destroy(): void {
    this.sprite.destroy()
    this.tag.destroy()
    this.dot.destroy()
    this.dndBar.destroy()
    this.devices.destroy()
    this.ring.destroy()
  }

  private applyPose(force: boolean): void {
    if (this.posture === 'walk') {
      this.sprite.anims.play(walkAnimKey(this.textureKey, this.dir), !force)
    } else {
      this.sprite.anims.stop()
      this.sprite.setFrame(this.posture === 'sit' ? sitFrame(this.dir) : idleFrame(this.dir))
    }
  }
}

const BADGE_SLOT = 10

// White icons on the colour of the name tag, to its right: a microphone and a camera, only the ones that are on.
function drawDeviceBadge(badge: Phaser.GameObjects.Graphics, { mic, cam }: AvatarLook, height: number): void {
  badge.clear()
  const slots = Number(mic) + Number(cam)
  if (slots === 0) return
  const middle = height / 2
  badge.fillStyle(0x141820, 0.72).fillRect(0, 0, slots * BADGE_SLOT + 2, height)
  badge.fillStyle(0xffffff).lineStyle(1, 0xffffff)
  if (mic) {
    badge.fillRoundedRect(4.5, middle - 4.5, 3, 5.5, 1.5)
    badge.beginPath().arc(6, middle - 0.5, 3, 0.15, Math.PI - 0.15).strokePath()
    badge.lineBetween(6, middle + 2.5, 6, middle + 4.5)
  }
  if (cam) {
    const x = mic ? BADGE_SLOT : 0
    badge.fillRoundedRect(x + 2, middle - 3, 5.5, 6, 1)
    badge.fillTriangle(x + 7.5, middle, x + 10, middle - 2.5, x + 10, middle + 2.5)
  }
}
