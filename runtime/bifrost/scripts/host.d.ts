// PJSR host boundary declarations. This directory does not depend on Node or browser types.
interface HostImage {
  readonly width: number;
  readonly height: number;
  readonly numberOfChannels: number;
  readonly isColor: boolean;
}

interface HostView {
  readonly id: string;
  readonly fullId: string;
  readonly isNull: boolean;
  readonly uniqueId: string;
  historyIndex: number;
  readonly canGoBackward: boolean;
  readonly canGoForward: boolean;
  readonly image: HostImage;
  readonly properties: string[];
  readonly stf: number[][];
  readonly processing: { length: number; at(index: number): { processId(): string; toSource(language?: string): string } };
  propertyValue(id: string): unknown;
}

interface HostImageWindow {
  readonly isNull: boolean;
  readonly mainView: HostView;
  readonly previews: HostView[];
  readonly bitsPerSample: number;
  readonly isFloatSample: boolean;
  readonly filePath: string;
  readonly hasAstrometricSolution: boolean;
  readonly isModified: boolean;
  readonly visible: boolean;
  show(): void;
  saveAs(path: string, queryOptions: boolean, allowMessages: boolean, strict: boolean, verifyOverwrite: boolean, formatHints: string): boolean;
  close(multiple?: boolean): number;
  forceClose(): void;
}

declare const File: {
  writeTextFile(path: string, text: string): void;
  move(sourcePath: string, targetPath: string): void;
  exists(path: string): boolean;
};

declare const View: {
  viewById(viewId: string): HostView | null;
};

declare const ImageWindow: {
  readonly windows: HostImageWindow[];
  readonly activeWindow: HostImageWindow | null;
  windowById(imageId: string): HostImageWindow | null;
  open(path: string, imageId?: string, formatHints?: string, copy?: boolean): HostImageWindow[];
};
