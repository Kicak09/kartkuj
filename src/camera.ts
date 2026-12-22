/** Brakujące w typach TypeScriptu fragmenty API aparatu. */
interface PhotoCapabilities {
  imageWidth?: { max: number };
  imageHeight?: { max: number };
}
interface ImageCaptureLike {
  takePhoto(settings?: { imageWidth?: number; imageHeight?: number }): Promise<Blob>;
  getPhotoCapabilities(): Promise<PhotoCapabilities>;
}
type ImageCaptureConstructor = new (track: MediaStreamTrack) => ImageCaptureLike;
type Capabilities = MediaTrackCapabilities & { torch?: boolean; focusMode?: string[] };

const PHOTO_TIMEOUT_MS = 5000;

export class Camera {
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private capture: ImageCaptureLike | null = null;
  private photoSettings: { imageWidth?: number; imageHeight?: number } = {};
  private photoFailures = 0;
  hasTorch = false;

  constructor() {
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
    this.video.setAttribute('playsinline', '');
  }

  get running(): boolean {
    return this.stream?.getVideoTracks()[0]?.readyState === 'live' && this.video.videoWidth > 0;
  }

  /** Wymiary zdjęcia, jakie faktycznie dostaniemy: z matrycy albo z klatki podglądu. */
  get shotSize(): { width: number; height: number } {
    if (this.takesPhotos && this.photoSettings.imageWidth && this.photoSettings.imageHeight) {
      return { width: this.photoSettings.imageWidth, height: this.photoSettings.imageHeight };
    }
    return { width: this.video.videoWidth, height: this.video.videoHeight };
  }

  /** Czy zdjęcia idą z matrycy aparatu, a nie z klatki podglądu. */
  get takesPhotos(): boolean {
    return this.capture !== null && this.photoFailures < 2;
  }

  async start(fullPhoto: boolean): Promise<void> {
    this.stop();
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Aparat działa tylko na stronie otwartej przez HTTPS, w aktualnej przeglądarce.');
    }
    const ImageCaptureClass = (window as { ImageCapture?: ImageCaptureConstructor }).ImageCapture;
    const photos = fullPhoto && ImageCaptureClass !== undefined;
    // Gdy zdjęcie robi matryca, podgląd może być mniejszy: telefon mniej się grzeje.
    // Gdy zdjęciem jest klatka podglądu (iPhone, iPad), od rozmiaru klatki zależy ostrość liter,
    // więc prosimy kolejno o największe rozmiary. Samo `ideal` Safari często zbywa klatką 1920 × 1080.
    const sizes: MediaTrackConstraints[] = photos
      ? [{ width: { ideal: 1920 }, height: { ideal: 1440 } }]
      : [
          { width: { min: 3800, ideal: 4032 }, height: { min: 2100, ideal: 3024 } },
          { width: { min: 3000, ideal: 3264 }, height: { min: 1700, ideal: 2448 } },
          { width: { min: 2500, ideal: 2592 }, height: { min: 1400, ideal: 1944 } },
          { width: { ideal: 4096 }, height: { ideal: 3072 } },
        ];
    let lastError: unknown = null;
    for (const size of sizes) {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, ...size },
        });
        break;
      } catch (error) {
        lastError = error;
        const name = (error as { name?: string }).name;
        // Tylko „za duży rozmiar” próbujemy dalej; brak zgody czy brak aparatu zgłaszamy od razu.
        if (name !== 'OverconstrainedError' && name !== 'ConstraintNotSatisfiedError') break;
      }
    }
    if (!this.stream) throw new Error(explain(lastError));
    const track = this.stream.getVideoTracks()[0]!;
    const capabilities = (track.getCapabilities?.() ?? {}) as Capabilities;
    this.hasTorch = capabilities.torch === true;
    if (capabilities.focusMode?.includes('continuous')) {
      await track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => undefined);
    }
    if (photos) {
      this.capture = new ImageCaptureClass(track);
      const can = await this.capture.getPhotoCapabilities().catch((): PhotoCapabilities => ({}));
      if (can.imageWidth?.max && can.imageHeight?.max) {
        this.photoSettings = { imageWidth: can.imageWidth.max, imageHeight: can.imageHeight.max };
      }
    }
    this.video.srcObject = this.stream;
    await this.video.play().catch(() => undefined);
  }

  stop(): void {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.capture = null;
    this.video.srcObject = null;
  }

  async setTorch(on: boolean): Promise<void> {
    await this.stream?.getVideoTracks()[0]?.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
  }

  /** Najlepsze zdjęcie, jakie daje urządzenie: z matrycy (Android), a gdy się nie da - klatka strumienia (iOS). */
  async shoot(): Promise<Blob | ImageBitmap> {
    if (this.capture && this.takesPhotos) {
      try {
        const photo = this.capture.takePhoto(this.photoSettings);
        return await Promise.race([
          photo,
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('takePhoto: limit czasu')), PHOTO_TIMEOUT_MS)),
        ]);
      } catch (error) {
        console.warn('takePhoto nie działa, używam klatki podglądu:', error);
        this.photoFailures++;
        this.photoSettings = {};
      }
    }
    return this.grab();
  }

  private async grab(): Promise<ImageBitmap> {
    const { video } = this;
    if (!this.running) throw new Error('Aparat się zatrzymał.');
    try {
      return await createImageBitmap(video);
    } catch {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d')!.drawImage(video, 0, 0);
      const bitmap = await createImageBitmap(canvas);
      canvas.width = canvas.height = 0;
      return bitmap;
    }
  }
}

function explain(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError') {
    return 'Brak zgody na aparat. Zezwól na niego w ustawieniach przeglądarki dla tej strony i spróbuj ponownie.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Nie znaleziono aparatu w tym urządzeniu.';
  if (name === 'NotReadableError') return 'Aparatu używa teraz inna aplikacja. Zamknij ją i spróbuj ponownie.';
  return error instanceof Error ? error.message : 'Nie udało się włączyć aparatu.';
}
