import { z } from 'zod';
import { openMeasurePage } from './page.js';
import { createOutput, type MeasureRequest } from './session.js';

const answersSchema = z.object({
  headphones: z.string().optional(),
  headphonesAfter: z.string().optional(),
});

const describe = (answer: string | undefined) =>
  answer === undefined ? 'not answered, the question is asked' : `"${answer}"`;

export const runAnswers = async (request: MeasureRequest) => {
  if (request.reanalyze) {
    throw new Error('measure:answers has nothing to analyze again');
  }
  const page = await openMeasurePage(request.device);
  try {
    const text = await page.callText({
      name: 'answers',
      forget: request.forget,
    });
    createOutput(request.outDir).write('answers.json', text);
    const answers = answersSchema.parse(JSON.parse(text));
    console.log(`The answer about headphones: ${describe(answers.headphones)}`);
    if (request.forget) {
      console.log(`After forgetting it: ${describe(answers.headphonesAfter)}`);
    }
  } finally {
    page.close();
  }
};
