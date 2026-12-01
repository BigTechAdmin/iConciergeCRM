import { Platform } from 'react-native';

/* =============================================================================
 * Marks a piece of the resident app the page translator must leave alone: the
 * council's own name, which is a name and not wording, even where one of its
 * words ("Council") is also a word of the product. react-native-web turns
 * dataSet into data-* attributes, so this becomes data-no-translate, which the
 * translator skips. Off the web there is nothing to mark.
 * ===========================================================================*/
export function noTranslate(): any {
  if (Platform.OS !== 'web') return {};
  return { dataSet: { noTranslate: 'true' } };
}
