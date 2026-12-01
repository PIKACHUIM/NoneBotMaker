import type { RuntimeBindings } from '../../shared/types';
import { processChatQueueMessage } from '../../server/chat-jobs-runner';

export interface QueueMessageLike {
  body: unknown;
  ack?(): void;
  retry?(): void;
}

export interface MessageBatchLike {
  queue: string;
  messages: QueueMessageLike[];
}

/**
 * Cloudflare Queues 消费者。消息体只带任务 id，实际内容在 D1 chat_jobs 中，
 * 因此 128 KB 队列上限与重试幂等都不依赖消息本身。
 */
export async function consumeChatQueue(batch: MessageBatchLike, bindings: RuntimeBindings): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processChatQueueMessage(bindings, message.body);
      message.ack?.();
    } catch (error) {
      console.error('Chat queue message failed.', error instanceof Error ? error.message : error);
      message.retry?.();
    }
  }
}
