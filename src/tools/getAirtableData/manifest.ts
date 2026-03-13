import { ToolManifest } from '../../lib/types';

export const getAirtableDataManifest: ToolManifest = {
  name: 'getAirtableData',
  description: 'Get data from Airtable',
  input_schema: {
    type: 'object',
    properties: {
      phoneNumber: {
        type: 'string',
        description: 'Phone number to look up'
      }
    },
    required: ['phoneNumber']
  }
};
