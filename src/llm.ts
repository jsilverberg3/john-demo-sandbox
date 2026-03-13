import 'dotenv/config';
import {
  BedrockRuntimeClient,
  InvokeModelWithResponseStreamCommand,
} from '@aws-sdk/client-bedrock-runtime';

// Local imports
import {
  LLMEvents,
  Store,
  TypedEventEmitter,
  LocalTemplateData,
} from './lib/types';
import { log } from './lib/utils/logger';
import { sendToWebhook } from './lib/utils/webhook';
import { tools } from './tools/manifest';
import { executeTool } from './tools/executors';

// ========================================
// LLM Configuration
// ========================================

export class LLMService {
  private client: BedrockRuntimeClient;
  private model: string;
  private store: Store = { context: {}, msgs: [] };
  private emitter = new TypedEventEmitter<LLMEvents>();
  private customerNumber: string;
  private templateData: LocalTemplateData | null = null;
  private currentRequest: AbortController | null = null;
  private currentResponseId: string = '';
  private _isVoiceCall: boolean = false;

  constructor(
    customerNumber: string,
    templateData: LocalTemplateData | null
  ) {
    this.customerNumber = customerNumber;
    this.templateData = templateData;
    this.client = new BedrockRuntimeClient({
      region: process.env.AWS_REGION || 'us-east-1',
      ...(process.env.AWS_ACCESS_KEY_ID
        ? {
            credentials: {
              accessKeyId: process.env.AWS_ACCESS_KEY_ID,
              secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
              ...(process.env.AWS_SESSION_TOKEN
                ? { sessionToken: process.env.AWS_SESSION_TOKEN }
                : {}),
            },
          }
        : {}),
    });
    this.model =
      process.env.ANTHROPIC_MODEL ||
      'anthropic.claude-sonnet-4-5-20251001-v1:0';
  }

  public async setCallContext(from: string, to: string, direction: string, callSid: string) {
    const callerPhoneNumber = direction.includes('outbound') ? to : from;
    const twilioNumber = direction.includes('outbound') ? from : to;

    if (this.templateData) {
      this.templateData.toolData = this.templateData.toolData || {};
      this.templateData.toolData.twilioNumber = twilioNumber;
    }

    this.addMessage({
      role: 'system',
      content: `The customer's phone number is ${callerPhoneNumber} and the Twilio number you are calling from is ${twilioNumber}. Your call SID is ${callSid}. This is a ${direction} call.`,
    });
  }

  public async notifyInitialCallParams() {
    await sendToWebhook(
      {
        sender: 'begin',
        type: 'string',
        message: this.customerNumber,
        phoneNumber: this.customerNumber,
      },
      this.templateData?.webhookUrl
    ).catch((err: Error) => console.error('Failed to send to webhook:', err));

    this.addMessage({
      role: 'system',
      content: `The customer's phone number is ${this.customerNumber}.`,
    });

    if (this.templateData?.instructions) {
      console.log('📝 Adding instructions to LLM memory:');
      console.log('- Instructions length:', this.templateData.instructions.length, 'characters');
      console.log('- Instructions preview:', this.templateData.instructions.substring(0, 200) + '...');

      this.addMessage({
        role: 'system',
        content: this.templateData.instructions,
      });
    } else {
      console.log('❌ No instructions found in templateData');
    }

    if (this.templateData?.context) {
      console.log('📋 Adding context to LLM memory:');
      console.log('- Context length:', this.templateData.context.length, 'characters');
      console.log('- Context preview:', this.templateData.context.substring(0, 200) + '...');

      this.addMessage({
        role: 'system',
        content: this.templateData.context,
      });
    } else {
      console.log('❌ No context found in templateData');
    }

    console.log('🧠 LLM memory summary:');
    console.log('- Total messages in memory:', this.store.msgs.length);
    console.log('- System messages:', this.store.msgs.filter(m => m.role === 'system').length);
  }

  // Event emitter methods
  on: (typeof this.emitter)['on'] = (...args: any[]) => this.emitter.on(...(args as [any, any]));
  emit: (typeof this.emitter)['emit'] = (...args: any[]) => this.emitter.emit(...(args as [any, ...any[]]));
  removeAllListeners: (typeof this.emitter)['removeAllListeners'] = (...args: any[]) =>
    this.emitter.removeAllListeners(...(args as [any?]));

  // Voice call state management
  get isVoiceCall(): boolean {
    return this._isVoiceCall;
  }

  set isVoiceCall(value: boolean) {
    this._isVoiceCall = value;
  }

  // Add message to conversation history
  addMessage = (msg: {
    role: 'system' | 'user' | 'assistant';
    content: string;
  }) => {
    this.store.msgs.push(msg);

    // Kill switch: if message queue exceeds 300, end the call
    if (this.store.msgs.length > 300) {
      log.error({
        label: 'llm',
        phone: this.customerNumber,
        message: `Message queue exceeded 300 messages (${this.store.msgs.length}). Ending call for safety.`,
      });
      this.emit('handoff', {
        reasonCode: 'message_limit_exceeded',
        reason: 'Conversation exceeded maximum message limit for safety',
        messageCount: this.store.msgs.length,
      });
      return this;
    }
    return this;
  };

  // Process conversation and get response
  run = async (isUserPrompt: boolean = true) => {
    // Only cancel existing request if this is a user prompt (not a continuation)
    if (this.currentRequest && isUserPrompt) {
      this.currentRequest.abort();
      log.info({
        label: 'llm',
        phone: this.customerNumber,
        message: 'Cancelled previous request due to new prompt',
      });
    }

    // Create new abort controller for this request
    this.currentRequest = new AbortController();

    // Generate a new response ID for this response
    const responseId =
      Date.now().toString() + Math.random().toString(36).substr(2, 9);
    this.currentResponseId = responseId;

    try {
      // Bedrock takes system messages separately from conversation messages
      const systemContent = this.store.msgs
        .filter(m => m.role === 'system')
        .map(m => m.content)
        .join('\n\n');

      const conversationMsgs = this.store.msgs
        .filter(m => m.role !== 'system')
        .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content }));

      // Bedrock requires at least one message starting with 'user'
      const messages =
        conversationMsgs.length > 0
          ? conversationMsgs
          : [{ role: 'user' as const, content: 'Hello' }];

      const requestBody = {
        anthropic_version: 'bedrock-2023-05-31',
        max_tokens: 4096,
        system: systemContent,
        messages,
        tools: Object.values(tools).map(t => t.manifest),
        temperature: 0.1,
      };

      const command = new InvokeModelWithResponseStreamCommand({
        modelId: this.model,
        contentType: 'application/json',
        accept: 'application/json',
        body: JSON.stringify(requestBody),
      });

      const response = await this.client.send(command, {
        abortSignal: this.currentRequest.signal,
      });

      let fullText = '';
      let currentChunk = '';
      let currentToolName = '';
      let toolCallBuffer = '';
      let inToolUse = false;
      let toolCallInProgress = false;

      for await (const event of response.body!) {
        // Check if this request was cancelled
        if (this.currentRequest?.signal.aborted) {
          log.info({
            label: 'llm',
            phone: this.customerNumber,
            message: 'Request was cancelled, stopping processing',
          });
          return;
        }

        if (!event.chunk?.bytes) continue;

        const decoded = JSON.parse(new TextDecoder().decode(event.chunk.bytes));

        if (decoded.type === 'content_block_start') {
          if (decoded.content_block?.type === 'tool_use') {
            inToolUse = true;
            toolCallInProgress = true;
            currentToolName = decoded.content_block.name;
            toolCallBuffer = '';
          }
        } else if (decoded.type === 'content_block_delta') {
          if (decoded.delta?.type === 'text_delta') {
            const content = decoded.delta.text || '';
            currentChunk += content;
            fullText += content;

            if (
              currentChunk.length >= 10 ||
              content.includes('.') ||
              content.includes('?')
            ) {
              if (this.currentResponseId === responseId) {
                this.emit('text', currentChunk, false);
              } else {
                log.info({
                  label: 'llm',
                  phone: this.customerNumber,
                  message: `Ignoring text chunk from cancelled response: ${responseId}`,
                });
              }
              currentChunk = '';
            }
          } else if (decoded.delta?.type === 'input_json_delta') {
            toolCallBuffer += decoded.delta.partial_json || '';
          }
        } else if (decoded.type === 'content_block_stop' && inToolUse) {
          inToolUse = false;

          try {
            const args = JSON.parse(toolCallBuffer);

            log.tool_call({
              phone: this.customerNumber,
              message: currentToolName,
              data: {
                toolName: currentToolName,
                args,
              },
            });

            await sendToWebhook(
              {
                sender: 'system:tool',
                type: 'string',
                message: `Executing ${currentToolName} with args: ${toolCallBuffer}`,
                phoneNumber: this.customerNumber,
              },
              this.templateData?.webhookUrl
            ).catch(err =>
              log.error({
                label: 'webhook',
                phone: this.customerNumber,
                message: 'Failed to send tool execution',
                data: err,
              })
            );

            const result = await executeTool({
              currentToolName,
              args,
              toolData: this.templateData?.toolData || {},
              webhookUrl: this.templateData?.webhookUrl,
            });

            log.tool_result({
              phone: this.customerNumber,
              message: `${currentToolName} - ${result.success ? 'success' : 'failed'}`,
              data: {
                toolName: currentToolName,
                success: result.success,
                result: result.success ? result.data : result.error,
              },
            });

            await sendToWebhook(
              {
                sender: 'system:tool',
                type: 'string',
                message: result.success
                  ? `Tool ${currentToolName} succeeded: ${JSON.stringify(result.data)}`
                  : `Tool ${currentToolName} failed: ${result.error}`,
                phoneNumber: this.customerNumber,
              },
              this.templateData?.webhookUrl
            ).catch(err =>
              log.error({
                label: 'webhook',
                phone: this.customerNumber,
                message: 'Failed to send tool result',
                data: err,
              })
            );

            if (result.success) {
              this.addMessage({
                role: 'system',
                content: `Tool call ${currentToolName} succeeded with data: ${JSON.stringify(result.data)}`,
              });

              // Handle live agent handoff
              if (currentToolName === 'sendToLiveAgent') {
                this.emit('handoff', result.data);
                this.currentRequest = null;
                return;
              }

              // Handle language switching
              if (currentToolName === 'switchLanguage') {
                this.emit('language', result.data);
              }
            } else {
              this.addMessage({
                role: 'system',
                content: `Tool call ${currentToolName} failed: ${result.error}`,
              });
            }

            // Reset buffers after execution
            toolCallBuffer = '';
            currentToolName = '';
            toolCallInProgress = false;

            this.addMessage({
              role: 'system',
              content: 'Please continue the conversation based on the gathered information.',
            });
          } catch (e) {
            log.error({
              label: 'llm',
              phone: this.customerNumber,
              message: 'Failed to parse tool arguments',
              data: e,
            });
          }
        }
      }

      // Send any remaining text - only if this is still the current response
      if (currentChunk && this.currentResponseId === responseId) {
        this.emit('text', currentChunk, false);
      }

      // Send final chunk and full text
      if (fullText.length > 1 && this.currentResponseId === responseId) {
        this.emit('text', '', true, fullText);
      } else if (this.currentResponseId === responseId) {
        this.run(false); // Continue conversation (not a user prompt)
      }

      // Add assistant's response to conversation history
      if (fullText || toolCallInProgress) {
        this.addMessage({
          role: 'assistant',
          content: fullText,
        });
      }

      // Clear the current request since it's complete
      this.currentRequest = null;
    } catch (error: any) {
      // Check if this was an abort error
      if (
        error.name === 'AbortError' ||
        error.code === 'ABORT_ERR' ||
        error.message?.includes('aborted') ||
        error.message?.includes('cancelled') ||
        (this.currentRequest && this.currentRequest.signal.aborted)
      ) {
        log.info({
          label: 'llm',
          phone: this.customerNumber,
          message: 'Request was aborted/cancelled',
        });
        this.currentRequest = null;
        return;
      }

      log.error({
        label: 'llm',
        phone: this.customerNumber,
        message: 'Conversation error',
        data: {
          error: error.message || error.toString(),
          name: error.name,
          code: error.code,
        },
      });

      this.addMessage({
        role: 'assistant',
        content: 'I apologize, but I encountered an error. Could you please try again?',
      });

      this.currentRequest = null;
    }
  };
}
