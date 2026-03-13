import { ToolManifest } from '../../lib/types';

export const getSegmentProfileManifest: ToolManifest = {
  name: 'getSegmentProfile',
  description: 'Get Segment user profile',
  input_schema: {
    type: 'object',
    properties: {
      phone: {
        type: 'string',
        description: 'Phone number to look up'
      }
    },
    required: ['phone']
  }
};
