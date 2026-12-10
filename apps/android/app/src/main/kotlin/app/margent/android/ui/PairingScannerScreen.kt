package app.margent.android.ui

import android.Manifest
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.OptIn
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.margent.android.BuildConfig
import app.margent.android.R
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

@kotlin.OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PairingScannerScreen(
  onScan: (String) -> Unit,
  onCancel: () -> Unit,
  onOpenSettings: () -> Unit,
) {
  val context = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val hasCameraFeature = remember {
    context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)
  }
  var hasPermission by remember {
    mutableStateOf(
      ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
        PackageManager.PERMISSION_GRANTED,
    )
  }
  var askedPermission by remember { mutableStateOf(false) }

  // Re-check camera permission when returning from system Settings.
  DisposableEffect(lifecycleOwner, context) {
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_RESUME) {
        hasPermission = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
          PackageManager.PERMISSION_GRANTED
      }
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
  }

  val permissionLauncher = rememberLauncherForActivityResult(
    contract = ActivityResultContracts.RequestPermission(),
  ) { granted ->
    hasPermission = granted
    askedPermission = true
  }

  LaunchedEffect(hasCameraFeature, hasPermission) {
    if (hasCameraFeature && !hasPermission && !askedPermission) {
      permissionLauncher.launch(Manifest.permission.CAMERA)
    }
  }

  Scaffold(
    topBar = {
      TopAppBar(
        title = { Text(stringResource(R.string.scan_title)) },
        navigationIcon = {
          TextButton(onClick = onCancel) {
            Text(stringResource(R.string.action_cancel))
          }
        },
        actions = {
          if (BuildConfig.DEBUG) {
            TextButton(
              onClick = {
                val manager = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                val text = manager?.primaryClip?.getItemAt(0)?.coerceToText(context)?.toString()
                if (!text.isNullOrBlank()) {
                  onScan(text)
                }
              },
            ) {
              Text(stringResource(R.string.scan_paste))
            }
          }
        },
      )
    },
  ) { innerPadding ->
    Box(
      modifier = Modifier
        .fillMaxSize()
        .padding(innerPadding),
    ) {
      if (!hasCameraFeature || (!hasPermission && askedPermission)) {
        CameraUnavailable(
          supported = hasCameraFeature,
          onOpenSettings = onOpenSettings,
          modifier = Modifier.align(Alignment.Center),
        )
      } else if (hasPermission) {
        CameraQrPreview(
          onScan = onScan,
          modifier = Modifier.fillMaxSize(),
        )
        Surface(
          shape = RoundedCornerShape(12.dp),
          tonalElevation = 4.dp,
          color = MaterialTheme.colorScheme.surface.copy(alpha = 0.92f),
          modifier = Modifier
            .align(Alignment.BottomCenter)
            .navigationBarsPadding()
            .padding(24.dp),
        ) {
          Text(
            text = stringResource(R.string.scan_help),
            style = MaterialTheme.typography.bodyMedium,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
          )
        }
      }
    }
  }
}

@Composable
private fun CameraUnavailable(
  supported: Boolean,
  onOpenSettings: () -> Unit,
  modifier: Modifier = Modifier,
) {
  Column(
    modifier = modifier
      .padding(horizontal = 32.dp)
      .widthIn(max = 340.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Icon(
      imageVector = Icons.Outlined.PhotoCamera,
      contentDescription = null,
      modifier = Modifier.size(48.dp),
      tint = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    Text(
      text = stringResource(R.string.scan_camera_title),
      style = MaterialTheme.typography.titleLarge,
      textAlign = TextAlign.Center,
    )
    Text(
      text = stringResource(
        if (supported) R.string.scan_camera_denied else R.string.scan_camera_unsupported,
      ),
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      textAlign = TextAlign.Center,
    )
    if (supported) {
      Button(onClick = onOpenSettings) {
        Text(stringResource(R.string.action_open_settings))
      }
    }
  }
}

@OptIn(ExperimentalGetImage::class)
@Composable
private fun CameraQrPreview(
  onScan: (String) -> Unit,
  modifier: Modifier = Modifier,
) {
  val lifecycleOwner = LocalLifecycleOwner.current
  val scanned = remember { AtomicBoolean(false) }
  val disposed = remember { AtomicBoolean(false) }
  val executor = remember { Executors.newSingleThreadExecutor() }
  val cameraProviderRef = remember { mutableStateOf<ProcessCameraProvider?>(null) }
  val scanner = remember {
    BarcodeScanning.getClient(
      BarcodeScannerOptions.Builder()
        .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
        .build(),
    )
  }

  DisposableEffect(Unit) {
    onDispose {
      disposed.set(true)
      runCatching { cameraProviderRef.value?.unbindAll() }
      cameraProviderRef.value = null
      runCatching { scanner.close() }
      executor.shutdownNow()
    }
  }

  AndroidView(
    modifier = modifier,
    factory = { ctx ->
      val previewView = PreviewView(ctx)
      val providerFuture = ProcessCameraProvider.getInstance(ctx)
      providerFuture.addListener(
        {
          if (disposed.get()) return@addListener
          val provider = runCatching { providerFuture.get() }.getOrNull() ?: return@addListener
          cameraProviderRef.value = provider
          val preview = Preview.Builder().build().also {
            it.surfaceProvider = previewView.surfaceProvider
          }
          val analysis = ImageAnalysis.Builder()
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .build()
          analysis.setAnalyzer(executor) { imageProxy ->
            val mediaImage = imageProxy.image
            if (mediaImage == null || disposed.get() || scanned.get()) {
              imageProxy.close()
              return@setAnalyzer
            }
            val input = InputImage.fromMediaImage(mediaImage, imageProxy.imageInfo.rotationDegrees)
            scanner.process(input)
              .addOnSuccessListener { barcodes ->
                if (disposed.get()) return@addOnSuccessListener
                val payload = barcodes.firstNotNullOfOrNull { it.rawValue }
                if (payload != null && scanned.compareAndSet(false, true)) {
                  ContextCompat.getMainExecutor(ctx).execute {
                    if (!disposed.get()) onScan(payload)
                  }
                }
              }
              .addOnCompleteListener {
                imageProxy.close()
              }
          }
          runCatching {
            provider.unbindAll()
            provider.bindToLifecycle(
              lifecycleOwner,
              CameraSelector.DEFAULT_BACK_CAMERA,
              preview,
              analysis,
            )
          }
        },
        ContextCompat.getMainExecutor(ctx),
      )
      previewView
    },
  )
}
