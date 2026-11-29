export type {
  ChatAccountContext as QQAccountContext,
  ChatPlatformMessage as QQGroupMessage,
  ChatAttachment as QQAttachment,
} from '../types';

/**
 * 所有 QQ 账号共用的 Durable Object 实例名。
 * 按账号各建一个实例会让每条常驻 WebSocket 各占一份 128MB 计费内存。
 */
export const QQ_GATEWAY_OBJECT_NAME = 'qq-gateway';
