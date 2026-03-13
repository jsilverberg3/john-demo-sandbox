import { ToolManifest } from '../../lib/types';

export const sendToLiveAgentManifest: ToolManifest = {
  name: 'sendToLiveAgent',
  description: 'Transfer conversation to live agent',
  input_schema: {
    type: 'object',
    properties: {
      callSid: {
        type: 'string',
        description: 'Call SID from Twilio'
      },
      reason: {
        type: 'string',
        description: 'Reason for handoff'
      },
      priority: {
        type: 'string',
        description: 'Priority level',
        enum: ['low', 'medium', 'high', 'urgent']
      }
    },
    required: ['callSid', 'reason']
  }
};
