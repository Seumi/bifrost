import { runtimeDescribe } from "./commands/runtime-describe.js";
import { scriptEvaluate } from "./commands/script-evaluate.js";
import { processDescribe } from "./commands/process-describe.js";
import { processExecute } from "./commands/process-execute.js";
import { processValidate } from "./commands/process-validate.js";
import { historyList } from "./commands/history-list.js";
import { imageList } from "./commands/image-list.js";
import { imageDescribe } from "./commands/image-describe.js";
import { imageOpen } from "./commands/image-open.js";
import { imageSave } from "./commands/image-save.js";
import { imageClose } from "./commands/image-close.js";
import { historyDescribe } from "./commands/history-describe.js";
import { historySeek } from "./commands/history-seek.js";
import { historyCheckpoint } from "./commands/history-checkpoint.js";
import { historyRestore } from "./commands/history-restore.js";
import {
  nativeImageArtifactScan,
  nativeImageChannelRegression,
  nativeImageColorSpectrum,
  nativeImageDiffAudit,
  nativeImageGradient,
  nativeImageHistogram,
  nativeImageNeutrality,
  nativeImageNoiseSpectrum,
  nativeImagePsf,
  nativeImageRender,
  nativeImageWcs,
  nativeProcessCatalog,
  nativeProcessMetadata,
} from "./commands/native-ops.js";
import { findItem } from "./es5.js";
import type { RegisteredOperation } from "./operation.js";

export const registry: readonly RegisteredOperation[] = [
  runtimeDescribe, scriptEvaluate, processDescribe, processExecute, processValidate,
  imageList, imageDescribe, imageOpen, imageSave, imageClose,
  historyDescribe, historySeek, historyCheckpoint, historyRestore, historyList,
  nativeProcessCatalog, nativeProcessMetadata, nativeImagePsf, nativeImageHistogram,
  nativeImageWcs, nativeImageRender, nativeImageGradient, nativeImageNeutrality,
  nativeImageNoiseSpectrum, nativeImageColorSpectrum, nativeImageDiffAudit,
  nativeImageChannelRegression, nativeImageArtifactScan,
];

export function getOperation(name: string): RegisteredOperation | undefined {
  return findItem(registry, (operation) => operation.name === name);
}
