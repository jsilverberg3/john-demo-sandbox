import { ToolManifest } from '../../lib/types';

export const sendRCSManifest: ToolManifest = {
  name: 'sendRCS',
  description: 'Send RCS message',
  input_schema: {
    type: 'object',
    properties: {
      to: {
        type: 'string',
        description: 'Phone number to send to'
      },
      message: {
        type: 'string',
        description: 'Message content'
      }
    },
    required: ['to', 'message']
  }
};
