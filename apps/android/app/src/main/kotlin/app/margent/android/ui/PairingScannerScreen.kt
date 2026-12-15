package app.margent.android.ui

import android.Manifest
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
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentPaste
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.margent.android.R
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import kotlinx.coroutines.launch
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

@kotlin.OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PairingScannerScreen(
  onScan: (String) -> Unit,
  onCancel: () -> Unit,
  onOpenSettings: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val context = LocalContext.current
  val haptics = LocalHapticFeedback.current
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

  var cameraFailed by remember { mutableStateOf(false) }
  val messages = remember { SnackbarHostState() }
  val scope = rememberCoroutineScope()
  val emptyMessage = stringResource(R.string.scan_empty_clipboard)
  val pasteFromClipboard: () -> Unit = {
    val text = clipboardPairingCode(context)
    if (text == null) {
      if (messages.currentSnackbarData == null) scope.launch { messages.showSnackbar(emptyMessage) }
    } else {
      haptics.performHapticFeedback(HapticFeedbackType.LongPress)
      onScan(text)
    }
  }

  val safeInsets = WindowInsets.systemBars.union(WindowInsets.displayCutout)

  Scaffold(
    modifier = modifier,
    contentWindowInsets = safeInsets,
    snackbarHost = { SnackbarHost(messages) },
    topBar = {
      TopAppBar(
        windowInsets = safeInsets.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top),
        colors = TopAppBarDefaults.topAppBarColors(
          containerColor = MaterialTheme.colorScheme.surface,
        ),
        title = {
          Text(
            text = stringResource(R.string.scan_title),
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        },
        navigationIcon = {
          TextButton(onClick = onCancel) {
            Text(stringResource(R.string.action_cancel))
          }
        },
        actions = {
          TextButton(onClick = pasteFromClipboard) {
            Text(stringResource(R.string.scan_paste))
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
      if (!hasCameraFeature || cameraFailed || (!hasPermission && askedPermission)) {
        BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
          val minBodyHeight = maxHeight
          Box(
            modifier = Modifier
              .fillMaxSize()
              .verticalScroll(rememberScrollState())
              .heightIn(min = minBodyHeight)
              .padding(horizontal = 28.dp, vertical = 20.dp),
            contentAlignment = Alignment.Center,
          ) {
            CameraUnavailable(
              supported = hasCameraFeature && !cameraFailed,
              onOpenSettings = onOpenSettings,
              onPaste = pasteFromClipboard,
            )
          }
        }
      } else if (hasPermission) {
        CameraQrPreview(
          onUnavailable = { cameraFailed = true },
          onScan = { payload ->
            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
            onScan(payload)
          },
          modifier = Modifier.fillMaxSize(),
        )
        ScannerFrame()
        Surface(
          shape = CircleShape,
          tonalElevation = 4.dp,
          shadowElevation = 6.dp,
          color = MaterialTheme.colorScheme.surface.copy(alpha = 0.92f),
          border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
          modifier = Modifier
            .align(Alignment.BottomCenter)
            .padding(24.dp)
            .widthIn(max = 380.dp),
        ) {
          Text(
            text = stringResource(R.string.scan_help),
            style = MaterialTheme.typography.bodyMedium,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(horizontal = 18.dp, vertical = 11.dp),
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
  onPaste: () -> Unit,
  modifier: Modifier = Modifier,
) {
  Column(
    modifier = modifier.widthIn(max = 340.dp),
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
      style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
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
      Button(
        onClick = onOpenSettings,
        shape = CircleShape,
        modifier = Modifier.defaultMinSize(minWidth = 156.dp, minHeight = 44.dp),
      ) {
        Text(stringResource(R.string.action_open_settings))
      }
      OutlinedButton(
        onClick = onPaste,
        shape = CircleShape,
        modifier = Modifier.defaultMinSize(minWidth = 156.dp, minHeight = 44.dp),
      ) {
        Icon(
          imageVector = Icons.Outlined.ContentPaste,
          contentDescription = null,
          modifier = Modifier.size(18.dp),
        )
        Spacer(modifier = Modifier.width(8.dp))
        Text(stringResource(R.string.scan_paste))
      }
    } else {
      Button(
        onClick = onPaste,
        shape = CircleShape,
        modifier = Modifier.defaultMinSize(minWidth = 156.dp, minHeight = 44.dp),
      ) {
        Icon(
          imageVector = Icons.Outlined.ContentPaste,
          contentDescription = null,
          modifier = Modifier.size(18.dp),
        )
        Spacer(modifier = Modifier.width(8.dp))
        Text(stringResource(R.string.scan_paste))
      }
    }
  }
}

@Composable
private fun ScannerFrame() {
  Canvas(Modifier.fillMaxSize().padding(bottom = 72.dp)) {
    val side = minOf(300.dp.toPx(), size.minDimension * 0.78f)
    val origin = center - Offset(side / 2, side / 2)
    val radius = CornerRadius(24.dp.toPx())
    val frame = Path().apply {
      addRoundRect(RoundRect(origin.x, origin.y, origin.x + side, origin.y + side, radius))
    }
    clipPath(frame, ClipOp.Difference) {
      drawRect(Color.Black.copy(alpha = 0.46f), size = Size(size.width, size.height + 72.dp.toPx()))
    }
    drawRoundRect(Color.White, origin, Size(side, side), radius, style = Stroke(2.dp.toPx()))
  }
}

@OptIn(ExperimentalGetImage::class)
@Composable
private fun CameraQrPreview(
  onUnavailable: () -> Unit,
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
          val provider = runCatching { providerFuture.get() }.getOrNull()
          if (provider == null) {
            onUnavailable()
            return@addListener
          }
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
          }.onFailure { onUnavailable() }
        },
        ContextCompat.getMainExecutor(ctx),
      )
      previewView
    },
  )
}
