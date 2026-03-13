import { ToolManifest } from '../../lib/types';

export const getSegmentEventsManifest: ToolManifest = {
  name: 'getSegmentEvents',
  description: 'Get Segment user events',
  input_schema: {
    type: 'object',
    properties: {
      phone: {
        type: 'string',
        description: 'Phone number to look up events for'
      }
    },
    required: ['phone']
  }
};
