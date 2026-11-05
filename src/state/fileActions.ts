import { pickFiles } from '@/lib/download';
import { openAnyFile } from './session';

export async function openFromPicker(): Promise<void> {
  const [file] = await pickFiles('application/pdf,.pdf,.json,.milooze,.refiner');
  if (file) await openAnyFile(file);
}
