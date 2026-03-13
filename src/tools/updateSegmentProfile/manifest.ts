import { ToolManifest } from '../../lib/types';

export const updateSegmentProfileManifest: ToolManifest = {
  name: 'updateSegmentProfile',
  description: 'Update Segment user profile traits',
  input_schema: {
    type: 'object',
    properties: {
      phone: {
        type: 'string',
        description: 'Phone number to update'
      },
      traits: {
        type: 'object',
        description: 'Traits to update'
      }
    },
    required: ['phone']
  }
};
